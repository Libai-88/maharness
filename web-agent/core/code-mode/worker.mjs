// core/code-mode/worker.mjs —— Code-Mode QuickJS WASM 沙箱执行线程（纯 JS，随用随起、跑完即 terminate）
// 沙箱内无 process / require / fetch / Buffer / 文件系统 / 网络 API；
// 唯一外部入口是 globalThis.tools.call(name, args) 与 tools.batch(calls)，经 postMessage 回流宿主统一工具闸门。
import { parentPort, workerData } from 'node:worker_threads';
import { getQuickJS } from 'quickjs-emscripten';

const state = {
  deadline: Date.now() + (workerData.computeTimeoutMs ?? 5000),
  finished: false,
};

function post(message) {
  parentPort.postMessage(message);
}

function callSandboxString(ctx, fnName, argHandle) {
  const fn = ctx.getProp(ctx.global, fnName);
  try {
    const res = ctx.callFunction(fn, ctx.global, argHandle ? [argHandle] : []);
    if (res.error) {
      const text = ctx.getString(res.error);
      res.error.dispose();
      throw new Error(text || `${fnName} failed`);
    }
    const str = ctx.getString(res.value);
    res.value.dispose();
    return str;
  } finally {
    fn.dispose();
  }
}

function sendDoneFromRaw(rawJson) {
  if (state.finished) return;
  state.finished = true;
  const maxChars = workerData.maxOutputChars ?? 32_768;
  const truncated = rawJson.length > maxChars;
  post({ type: 'done', ok: true, rawJson: rawJson.slice(0, maxChars), truncated });
}

function sendDoneFromError(errText, interrupted = false) {
  if (state.finished) return;
  state.finished = true;
  let parsed = { name: 'Error', message: errText || 'Unknown error', stack: '' };
  try {
    parsed = JSON.parse(errText || '{}');
  } catch {
    /* keep fallback */
  }
  const message = String(parsed.message || 'Unknown error');
  const isInterrupt = interrupted || /interrupted/i.test(message);
  post({
    type: 'done',
    ok: false,
    kind: isInterrupt ? 'timeout' : 'script',
    error: `${parsed.name || 'Error'}: ${message}`,
    stack: String(parsed.stack || '').slice(0, 2000),
  });
}

const SANDBOX_PRELUDE = `(() => {
  const pending = new Map();
  let seq = 0;
  globalThis.tools = Object.freeze({
    call: (name, args) => new Promise((resolve) => {
      if (typeof name !== 'string' || !name) throw new TypeError('tools.call(name, args) 需要非空字符串工具名');
      const id = String(++seq);
      pending.set(id, resolve);
      const payload = JSON.stringify(args === undefined ? {} : args);
      __nativeBridge(id, name, payload);
    }),
    batch: (calls = []) => Promise.all(Array.from(calls, (c) =>
      Array.isArray(c) ? globalThis.tools.call(c[0], c[1]) : globalThis.tools.call(c && c.name, (c && c.args) || {})
    )),
  });
  Object.defineProperty(globalThis, 'tools', { writable: false, configurable: false });
  globalThis.__settleBridge = (id, payloadJson) => {
    const resolve = pending.get(String(id));
    if (!resolve) return false;
    pending.delete(Number(id));
    try { resolve(JSON.parse(payloadJson)); } catch { resolve(payloadJson); }
    return true;
  };
  globalThis.__ser = (v) => {
    const s = JSON.stringify(v === undefined ? null : v);
    return s === undefined ? 'null' : s;
  };
  globalThis.__errText = (e) => {
    try {
      return JSON.stringify({
        name: e && e.name ? String(e.name) : 'Error',
        message: e && e.message ? String(e.message) : String(e),
        stack: e && e.stack ? String(e.stack).slice(0, 2000) : '',
      });
    } catch { return JSON.stringify({ name: 'Error', message: 'unprintable error' }); }
  };
  return true;
})()`;

async function main() {
  const qjs = await getQuickJS();
  const runtime = qjs.newRuntime();
  runtime.setMemoryLimit((workerData.memoryLimitMb ?? 64) * 1024 * 1024);
  runtime.setMaxStackSize((workerData.maxStackKb ?? 512) * 1024);
  runtime.setInterruptHandler(() => Date.now() > state.deadline);
  const ctx = runtime.newContext();

  ctx.setProp(
    ctx.global,
    '__nativeBridge',
    ctx.newFunction('__nativeBridge', (idH, nameH, argsH) => {
      const id = ctx.getString(idH);
      const name = ctx.getString(nameH);
      let args = {};
      try {
        args = JSON.parse(ctx.getString(argsH));
      } catch {
        args = {};
      }
      post({ type: 'call', id: Number(id), name, args });
    }),
  );

  const drainJobs = () => {
    state.deadline = Date.now() + (workerData.computeTimeoutMs ?? 5000);
    const res = runtime.executePendingJobs();
    if (res?.error) {
      const errText = callSandboxString(ctx, '__errText', res.error);
      res.error.dispose();
      sendDoneFromError(errText);
      return false;
    }
    return !state.finished;
  };

  parentPort.on('message', (msg) => {
    if (msg?.type !== 'result' || state.finished) return;
    try {
      state.deadline = Date.now() + (workerData.computeTimeoutMs ?? 5000);
      const idH = ctx.newString(String(msg.id));
      const payloadH = ctx.newString(String(msg.payload ?? '{}'));
      const ok = callSandboxStringBool(ctx, '__settleBridge', idH, payloadH);
      idH.dispose();
      payloadH.dispose();
      if (ok) drainJobs();
    } catch (err) {
      sendDoneFromError(JSON.stringify({ name: 'BridgeError', message: String(err?.message ?? err), stack: '' }), false);
    }
  });

  const prelude = ctx.evalCode(SANDBOX_PRELUDE);
  if (prelude.error) {
    const errText = callSandboxString(ctx, '__errText', prelude.error);
    prelude.error.dispose();
    sendDoneFromError(errText);
    return;
  }
  prelude.value.dispose();

  const wrapped = `(async () => {\n${String(workerData.code || '')}\n})()\n//# sourceURL=codemode.js`;
  state.deadline = Date.now() + (workerData.computeTimeoutMs ?? 5000);
  const evaled = ctx.evalCode(wrapped);
  if (evaled.error) {
    const errText = callSandboxString(ctx, '__errText', evaled.error);
    evaled.error.dispose();
    sendDoneFromError(errText);
    return;
  }

  const thenFn = ctx.getProp(evaled.value, 'then');
  const onOk = ctx.newFunction('__onCodemodeOk', (valH) => {
    try {
      const raw = callSandboxString(ctx, '__ser', valH);
      sendDoneFromRaw(raw);
    } catch (err) {
      sendDoneFromError(
        JSON.stringify({ name: 'ResultError', message: `结果无法 JSON 序列化（避免循环引用）：${String(err?.message ?? err)}`, stack: '' }),
      );
    }
  });
  const onErr = ctx.newFunction('__onCodemodeErr', (errH) => {
    const errText = callSandboxString(ctx, '__errText', errH);
    sendDoneFromError(errText);
  });
  const thenRes = ctx.callFunction(thenFn, evaled.value, [onOk, onErr]);
  if (thenRes.error) {
    const errText = callSandboxString(ctx, '__errText', thenRes.error);
    thenRes.error.dispose();
    sendDoneFromError(errText);
    return;
  }
  thenRes.value.dispose();
  thenFn.dispose();
  evaled.value.dispose();

  drainJobs();
}

function callSandboxStringBool(ctx, fnName, arg1, arg2) {
  const fn = ctx.getProp(ctx.global, fnName);
  try {
    const res = ctx.callFunction(fn, ctx.global, [arg1, arg2]);
    if (res.error) {
      res.error.dispose();
      return false;
    }
    const val = ctx.dump(res.value);
    res.value.dispose();
    return Boolean(val);
  } finally {
    fn.dispose();
  }
}

main().catch((err) => {
  sendDoneFromError(JSON.stringify({ name: 'SandboxInitError', message: String(err?.message ?? err), stack: '' }));
});
