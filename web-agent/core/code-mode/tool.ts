// core/code-mode/tool.ts —— `codemode` 组合工具：QuickJS WASM 沙箱内脚本编排多个工具，只回传精简结果
// 复用原生组合工具契约（ToolDef.invokesTools + ToolContext.invoke → createToolBroker）：
// 每次子调用独立经过 schema 校验、权限子集检查（禁 admin/delegate/自身递归）、审批挂起（原生 Promise 挂起，
// 批准后恰好执行一次）、副作用账本、toolJournal 与 tool_start/tool_result 事件，绝不另起直连后门。
import { createHash } from 'node:crypto';
import type { ToolContext, ToolDef, ToolResult } from '../../kernel/plugin-api';
import { clampNumber, type CodeModeInvoke, type CodeModeRunResult, runCodeModeScript } from './runner';

export interface CodeModeToolOptions {
  /** 查询当前可用工具定义，用于只读/写调度判定（权限放行仍由 broker 权威判定）。 */
  listTools: () => ToolDef[];
}

const BLOCKED_IN_SCRIPT = new Set(['manage_tools', 'manage_capabilities', 'codemode']);

const DESCRIPTION = [
  '在 QuickJS WASM 沙箱执行 JS 编排工具，中间结果留在脚本内过滤聚合、只 return 精简小结，适合批量读多页/多篇大返回后汇总；少量或单次工具调用请直接调用对应工具，不用本工具。',
  '契约：顶层 await / return；`await tools.call(name, args)` 成功直接返回工具 data、失败或拒绝返回 `{ok:false, code, error}`（不抛异常，可用 `if (r && r.ok === false)` 写 fallback）；`await tools.batch([{name,args},...])`（或 `[[name,args],...]`）并发发起且结果顺序一致（只读并发、写自动串行、需审批自动挂起）。',
  '边界：默认单段同步计算 5s 超时（await 等待工具不计）、整次 120s；超时后已发写操作勿盲目重放；禁止脚本内调 manage_tools / codemode / admin / delegate 权限工具。',
  '示例：`const ids = (await tools.call("search_docs", {query:"x"})).docs.map(d => d.id); const rs = await tools.batch(ids.map(id => ({name:"read_doc",args:{id}}))); return rs.filter(r => !(r && r.ok === false)).length;`',
].join('\n');

const USAGE = "codemode({ code: \"const a = await tools.call('search_files', { pattern: 'TODO' }); return a;\" })";

function createGuardedInvoke(catalog: ToolDef[], baseInvoke: NonNullable<ToolContext['invoke']>): CodeModeInvoke {
  const byName = new Map(catalog.map((tool) => [tool.name, tool] as const));
  return async (name, subArgs, signal) => {
    if (BLOCKED_IN_SCRIPT.has(name)) {
      return {
        ok: false,
        failure: { code: 'CODEMODE_BLOCKED_TARGET' },
        error: `工具 ${name} 不允许在 Code-Mode 脚本内调用，请在主对话中直接使用`,
      };
    }
    const target = byName.get(name);
    if (target && (target.permissions.includes('admin') || target.permissions.includes('delegate') || target.delegates)) {
      return { ok: false, failure: { code: 'TOOL_PERMISSION' }, error: `工具 ${name} 具有 admin/delegate 权限，Code-Mode 脚本内禁止调用` };
    }
    return baseInvoke(name, subArgs, signal);
  };
}

function toToolFailureResult(res: Extract<CodeModeRunResult, { ok: false }>): ToolResult {
  const failureCode =
    res.kind === 'timeout'
      ? 'CODEMODE_TIMEOUT'
      : res.kind === 'cancelled'
        ? 'CODEMODE_CANCELLED'
        : res.kind === 'bridge'
          ? 'CODEMODE_BRIDGE_ERROR'
          : 'CODEMODE_SCRIPT_ERROR';
  const hint =
    res.kind === 'timeout' || res.kind === 'cancelled'
      ? '（注意：超时/取消前已发出的写工具可能已部分执行，请先只读核实外部状态，不要盲目重放写操作。）'
      : res.kind === 'script'
        ? '（修正 JavaScript 代码后重试；若是结果超限请先在脚本内聚合/过滤再 return。）'
        : '';
  const stack = res.stack ? `\n${res.stack.slice(0, 1_200)}` : '';
  return {
    ok: false,
    error: `Code-Mode 执行失败 [${res.kind}]：${res.error}${stack}${hint}`,
    failure: { code: failureCode, retryable: res.kind === 'script', outcome: res.calls.length > 0 ? 'unknown' : 'not_started' },
    cacheable: false,
  };
}

function summarizeCalls(calls: { name: string; ok: boolean }[]): Record<string, { total: number; failed: number }> {
  const summary: Record<string, { total: number; failed: number }> = {};
  for (const call of calls) {
    const entry = summary[call.name] ?? { total: 0, failed: 0 };
    summary[call.name] = entry;
    entry.total += 1;
    if (!call.ok) entry.failed += 1;
  }
  return summary;
}

async function runCodeModeHandler(options: CodeModeToolOptions, rawArgs: unknown, ctx: ToolContext): Promise<ToolResult> {
  const args = (rawArgs && typeof rawArgs === 'object' ? rawArgs : {}) as Record<string, unknown>;
  const code = typeof args.code === 'string' ? args.code : '';
  if (!code.trim()) return { ok: false, error: 'code 不能为空' };
  if (!ctx.invoke) {
    return {
      ok: false,
      error: '当前宿主未提供组合工具调用通道（ctx.invoke 缺失），无法运行 Code-Mode',
      failure: { code: 'CODEMODE_HOST_UNAVAILABLE', retryable: false, outcome: 'not_started' },
    };
  }
  const catalog = options.listTools();
  const byName = new Map(catalog.map((tool) => [tool.name, tool] as const));
  const num = (key: string) => (typeof args[key] === 'number' ? (args[key] as number) : undefined);
  const res = await runCodeModeScript({
    code,
    invoke: createGuardedInvoke(catalog, ctx.invoke),
    isReadOnly: (name, subArgs) => {
      const target = byName.get(name);
      if (!target) return false;
      let effect = target.sideEffect;
      try {
        if (target.classifySideEffect) effect = target.classifySideEffect(subArgs) ?? target.sideEffect;
      } catch {
        /* 分类异常时保守按声明副作用处理 */
      }
      return effect === 'none' || effect === 'read';
    },
    timeoutMs: num('timeoutMs'),
    computeTimeoutMs: num('computeTimeoutMs'),
    maxOutputChars: num('maxOutputChars'),
    signal: ctx.signal,
  });
  const codeSha256 = createHash('sha256').update(code).digest('hex').slice(0, 16);
  if (!res.ok) return toToolFailureResult(res);
  return {
    ok: true,
    data: {
      result: res.result,
      truncated: res.truncated,
      durationMs: res.durationMs,
      toolCalls: res.calls.length,
      toolCallSummary: summarizeCalls(res.calls),
      codeSha256,
      codeChars: code.length,
    },
    ...(res.truncated ? { truncated: true } : {}),
    cacheable: false,
  };
}

export function createCodeModeTool(options: CodeModeToolOptions): ToolDef {
  return {
    name: 'codemode',
    version: '1.0.0',
    description: DESCRIPTION,
    usage: USAGE,
    invokesTools: true,
    approval: false,
    sideEffect: 'external',
    group: 'read',
    permissions: ['workspace.read', 'workspace.write', 'network', 'process'],
    discovery: {
      onDemand: true,
      keywords: ['codemode', 'code-mode', 'code mode', '脚本编排', '工具编排', '批量工具', '循环调用', '聚合多工具', '并发检索'],
    },
    timeoutMs: 300_000,
    executionTimeoutMs: (args) =>
      clampNumber(Number((args as Record<string, unknown> | undefined)?.timeoutMs), 120_000, 5_000, 300_000) + 30_000,
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: ['code'],
      properties: {
        code: {
          type: 'string',
          minLength: 1,
          maxLength: 40_000,
          description:
            'JavaScript 函数体代码，可直接使用顶层 await 和 return，通过 await tools.call(name, args) / tools.batch(calls) 调用已授权工具。',
        },
        timeoutMs: {
          type: 'integer',
          minimum: 5_000,
          maximum: 300_000,
          description: '整次脚本含工具往返的 wall-clock 超时毫秒数（默认 120000）。',
        },
        computeTimeoutMs: {
          type: 'integer',
          minimum: 500,
          maximum: 60_000,
          description: '单段同步 JS 计算硬中断毫秒数（防 while(true) 死循环，默认 5000）。',
        },
        maxOutputChars: {
          type: 'integer',
          minimum: 512,
          maximum: 65_536,
          description: '最终 return 结果序列化后的最大字符数，超出截断（默认 32768）。',
        },
      },
    },
    output: '返回 { result, truncated, durationMs, toolCalls, toolCallSummary, codeSha256 }，其中 result 为脚本 return 的 JSON 可序列化值',
    outputSchema: { type: 'object' },
    handler: (args, ctx) => runCodeModeHandler(options, args, ctx),
  };
}
