// core/code-mode/runner.ts —— Code-Mode 宿主执行桥：worker_threads 生命周期 + tools 桥回流 + 超时/取消硬回收
// 隔离与性能契约：
// - 每次脚本在独立 worker 线程内创建独立 QuickJS WASM runtime，绝不触碰宿主事件循环（死循环 tick 不受阻）；
// - 完成/超时/异常/外部取消一律在 finally 中 worker.terminate()，WASM 内存 100% 归还 OS，零常驻 WASM 内存；
// - 并发上限 2 个沙箱，防止多会话同时跑 codemode 拖垮内存；
// - 工具桥调度：只读调用（sideEffect 'none' | 'read'）并发，其余一律进入 Promise 链串行执行（写操作确定性顺序）。
import { Worker } from 'node:worker_threads';

function createLimiter(limit: number) {
  let active = 0;
  const queue: Array<() => void> = [];
  const release = () => {
    active -= 1;
    pump();
  };
  const pump = () => {
    if (active >= limit || queue.length === 0) return;
    active += 1;
    queue.shift()?.();
  };
  const acquire = (signal?: AbortSignal): Promise<() => void> =>
    new Promise((resolve, reject) => {
      if (signal?.aborted) {
        reject(new Error('aborted'));
        return;
      }
      const tryRun = () => {
        signal?.removeEventListener('abort', onAbort);
        resolve(release);
      };
      const onAbort = () => {
        const idx = queue.indexOf(tryRun);
        if (idx >= 0) queue.splice(idx, 1);
        reject(new Error('aborted'));
      };
      signal?.addEventListener('abort', onAbort, { once: true });
      queue.push(tryRun);
      pump();
    });
  return { acquire };
}
const limiter = createLimiter(2);

export type CodeModeInvoke = (name: string, args: unknown, signal?: AbortSignal) => Promise<unknown>;

export interface CodeModeRunOptions {
  code: string;
  invoke: CodeModeInvoke;
  /** 判定子工具是否只读（返回 true 可并发，否则串行排队）；缺省保守视为写（串行）。 */
  isReadOnly?: (name: string, args: unknown) => boolean;
  /** 整次执行 wall-clock 超时（含工具往返与审批挂起），默认 120_000ms，范围 5_000–300_000。 */
  timeoutMs?: number;
  /** 单段连续同步 JS 计算硬中断上限（死循环掐断），默认 5_000ms，范围 500–60_000。 */
  computeTimeoutMs?: number;
  /** 沙箱线性内存上限 MiB，默认 64。 */
  memoryLimitMb?: number;
  /** 脚本最终返回值最大序列化字符数，默认 32_768，上限 65_536。 */
  maxOutputChars?: number;
  /** 单个工具返回给沙箱的序列化字符上限，默认 200_000，超出截断并标注。 */
  maxToolResultChars?: number;
  /** 外部取消信号（如任务被用户停止）。 */
  signal?: AbortSignal;
}

export interface CodeModeToolCallStat {
  name: string;
  ok: boolean;
  durationMs: number;
  denied?: boolean;
}

export type CodeModeRunResult =
  | { ok: true; result: unknown; truncated: boolean; durationMs: number; calls: CodeModeToolCallStat[] }
  | {
      ok: false;
      kind: 'timeout' | 'script' | 'cancelled' | 'bridge';
      error: string;
      stack?: string;
      durationMs: number;
      calls: CodeModeToolCallStat[];
    };

interface ResolvedConfig {
  timeoutMs: number;
  computeTimeoutMs: number;
  memoryLimitMb: number;
  maxOutputChars: number;
  maxToolResultChars: number;
}

export function clampNumber(value: number | undefined, fallback: number, min: number, max: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
  return Math.min(max, Math.max(min, Math.round(value)));
}

/** 把子工具结果映射为脚本友好的返回值：成功直接给 data，失败给 { ok:false, code, error } 结构化对象。 */
export function shapeToolResultForScript(raw: unknown): unknown {
  if (!raw || typeof raw !== 'object') return raw;
  const record = raw as Record<string, unknown>;
  if (record.ok === false || (record.failure && typeof record.failure === 'object')) {
    const failure = (record.failure as Record<string, unknown> | undefined) ?? {};
    return {
      ok: false,
      code: String(failure.code ?? record.code ?? 'TOOL_FAILED'),
      error: String(record.error ?? failure.message ?? '工具调用失败'),
    };
  }
  if ('data' in record && record.data !== undefined) return record.data;
  return record;
}

function formatToolPayload(raw: unknown, maxChars: number): string {
  let text: string;
  try {
    text = JSON.stringify(shapeToolResultForScript(raw)) ?? 'null';
  } catch {
    text = JSON.stringify({ ok: false, code: 'RESULT_SERIALIZE_ERROR', error: '工具结果无法 JSON 序列化' });
  }
  if (text.length > maxChars) {
    return JSON.stringify({
      ok: false,
      code: 'TOOL_RESULT_TRUNCATED',
      error: `单个工具结果超过 ${maxChars} 字符，请在脚本内加参数缩小查询范围或分页过滤`,
      preview: text.slice(0, Math.min(maxChars, 20_000)),
    });
  }
  return text;
}

function parseScriptOutput(rawJson: string, truncated: boolean): { result: unknown; truncated: boolean } {
  try {
    return { result: JSON.parse(rawJson) as unknown, truncated };
  } catch {
    return {
      result: truncated ? { partialText: `${rawJson}\n...[输出已截断，请先在脚本内聚合/过滤/分页后再 return]` } : rawJson,
      truncated,
    };
  }
}

function bridgeFailure(kind: 'bridge' | 'script', error: string, startedAt: number, calls: CodeModeToolCallStat[]): CodeModeRunResult {
  return { ok: false, kind, error, durationMs: Date.now() - startedAt, calls };
}

function resolveDoneMessage(msg: Record<string, unknown>, startedAt: number, calls: CodeModeToolCallStat[]): CodeModeRunResult {
  if (msg.ok) {
    const parsed = parseScriptOutput(String(msg.rawJson ?? 'null'), Boolean(msg.truncated));
    return { ok: true, result: parsed.result, truncated: parsed.truncated, durationMs: Date.now() - startedAt, calls };
  }
  return {
    ok: false,
    kind: msg.kind === 'timeout' ? 'timeout' : 'script',
    error: String(msg.error ?? '脚本执行失败'),
    ...(msg.stack ? { stack: String(msg.stack) } : {}),
    durationMs: Date.now() - startedAt,
    calls,
  };
}

function createToolInvoker(options: CodeModeRunOptions, controller: AbortController, calls: CodeModeToolCallStat[]) {
  return async (name: string, args: unknown): Promise<unknown> => {
    const t0 = Date.now();
    try {
      const raw = await options.invoke(name, args, controller.signal);
      const shaped = shapeToolResultForScript(raw) as { ok?: unknown } | null;
      const failed = Boolean(shaped && typeof shaped === 'object' && shaped.ok === false);
      calls.push({ name, ok: !failed, durationMs: Date.now() - t0, ...(failed ? { denied: true } : {}) });
      return raw;
    } catch (err) {
      calls.push({ name, ok: false, durationMs: Date.now() - t0, denied: false });
      return { ok: false, code: 'TOOL_INVOKE_ERROR', error: String((err as Error)?.message ?? err) };
    }
  };
}

function createCallDispatcher(
  options: CodeModeRunOptions,
  cfg: ResolvedConfig,
  controller: AbortController,
  calls: CodeModeToolCallStat[],
) {
  let writeChain: Promise<unknown> = Promise.resolve();
  const invokeOne = createToolInvoker(options, controller, calls);
  const deliver = (target: Worker, id: number, rawResult: unknown) => {
    if (!controller.signal.aborted) {
      target.postMessage({ type: 'result', id, payload: formatToolPayload(rawResult, cfg.maxToolResultChars) });
    }
  };
  return (target: Worker, msg: Record<string, unknown>) => {
    const id = Number(msg.id);
    const name = String(msg.name ?? '');
    const args = msg.args;
    let readOnly = false;
    try {
      readOnly = options.isReadOnly ? options.isReadOnly(name, args) === true : false;
    } catch {
      readOnly = false;
    }
    if (readOnly) {
      void invokeOne(name, args).then((res) => deliver(target, id, res));
      return;
    }
    writeChain = writeChain
      .then(() => invokeOne(name, args))
      .then(
        (res) => deliver(target, id, res),
        (res) => deliver(target, id, res),
      );
  };
}

function runWorkerSession(
  options: CodeModeRunOptions,
  cfg: ResolvedConfig,
  controller: AbortController,
  calls: CodeModeToolCallStat[],
  startedAt: number,
): Promise<CodeModeRunResult> {
  return new Promise<CodeModeRunResult>((resolve) => {
    let target: Worker | undefined;
    let settled = false;
    const onAbort = () => {
      if (target) void target.terminate();
    };
    const finish = (res: CodeModeRunResult) => {
      if (settled) return;
      settled = true;
      controller.signal.removeEventListener('abort', onAbort);
      if (target) void target.terminate();
      resolve(res);
    };
    const dispatch = createCallDispatcher(options, cfg, controller, calls);
    let spawned: Worker;
    try {
      spawned = new Worker(new URL('./worker.mjs', import.meta.url), {
        workerData: {
          code: options.code,
          computeTimeoutMs: cfg.computeTimeoutMs,
          memoryLimitMb: cfg.memoryLimitMb,
          maxOutputChars: cfg.maxOutputChars,
        },
      });
    } catch (err) {
      finish(bridgeFailure('bridge', `沙箱启动失败：${String((err as Error)?.message ?? err)}`, startedAt, calls));
      return;
    }
    target = spawned;
    controller.signal.addEventListener('abort', onAbort, { once: true });
    if (controller.signal.aborted) void target.terminate();
    spawned.on('message', (msg) => {
      if (!msg || typeof msg !== 'object') return;
      if (msg.type === 'done') finish(resolveDoneMessage(msg as Record<string, unknown>, startedAt, calls));
      else if (msg.type === 'call') dispatch(spawned, msg as Record<string, unknown>);
    });
    spawned.on('error', (err) => finish(bridgeFailure('bridge', `沙箱线程异常：${err.message}`, startedAt, calls)));
    spawned.on('exit', (code) => finish(bridgeFailure('bridge', `沙箱线程提前退出（exit=${code}）`, startedAt, calls)));
  });
}

/** 执行一次 Code-Mode 脚本；不抛业务异常，所有失败以结构化 CodeModeRunResult 返回。 */
export async function runCodeModeScript(options: CodeModeRunOptions): Promise<CodeModeRunResult> {
  const cfg: ResolvedConfig = {
    timeoutMs: clampNumber(options.timeoutMs, 120_000, 5_000, 300_000),
    computeTimeoutMs: clampNumber(options.computeTimeoutMs, 5_000, 500, 60_000),
    memoryLimitMb: clampNumber(options.memoryLimitMb, 64, 16, 256),
    maxOutputChars: clampNumber(options.maxOutputChars, 32_768, 512, 65_536),
    maxToolResultChars: clampNumber(options.maxToolResultChars, 200_000, 10_000, 500_000),
  };
  let release: () => void;
  try {
    release = await limiter.acquire(options.signal);
  } catch {
    return { ok: false, kind: 'cancelled', error: '排队获取沙箱执行槽时任务已取消', durationMs: 0, calls: [] };
  }
  const startedAt = Date.now();
  const calls: CodeModeToolCallStat[] = [];
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const onAbort = () => controller.abort('外部任务已取消');
  if (options.signal?.aborted) {
    release();
    return { ok: false, kind: 'cancelled', error: '任务已被取消', durationMs: Date.now() - startedAt, calls };
  }
  options.signal?.addEventListener('abort', onAbort, { once: true });
  if (options.signal?.aborted) onAbort();
  const abortResult = new Promise<CodeModeRunResult>((resolve) => {
    controller.signal.addEventListener('abort', () => {
      resolve({ ok: false, kind: 'cancelled', error: '任务已取消，Code-Mode 沙箱已终止', durationMs: Date.now() - startedAt, calls });
    });
  });
  try {
    const timeoutResult = new Promise<CodeModeRunResult>((resolve) => {
      timer = setTimeout(() => {
        resolve({
          ok: false,
          kind: 'timeout',
          error: `Code-Mode 整次执行超过 ${cfg.timeoutMs}ms 硬超时上限，已强制终止沙箱`,
          durationMs: Date.now() - startedAt,
          calls,
        });
        controller.abort('wall-clock timeout');
      }, cfg.timeoutMs);
    });
    return await Promise.race([runWorkerSession(options, cfg, controller, calls, startedAt), timeoutResult, abortResult]);
  } finally {
    if (timer) clearTimeout(timer);
    options.signal?.removeEventListener('abort', onAbort);
    controller.abort('run-finished-cleanup');
    release();
  }
}
