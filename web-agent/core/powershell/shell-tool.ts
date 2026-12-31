/** core/powershell/shell-tool.ts —— powershell_execute 工具定义与跨 shell 策略（拆出以控制入口文件规模）。 */
import type { PluginContext, ToolContext } from '../../kernel/plugin-api';
import { stripTerminalControls } from '../terminal-controls';
import { handlerNeedsApproval } from './approval';
import { clampOutputBudget, type ShellAdapter, type ShellId, resolveShellPolicy } from './shell-adapter';
import { commandFailureOutcome, normalizeTimeoutFor } from './timeout';

interface ExecuteDeps {
  maxOutput: number;
  assessCommand: (command: string) => { needsApproval: boolean; reason: string };
  powershellSideEffect: (command: string) => string;
  run: (
    command: string,
    timeoutMs: number,
    cwd: string,
    signal: AbortSignal | undefined,
    isolated: boolean,
    shell: ShellId | 'auto',
  ) => Promise<{
    code: number;
    stdout: string;
    stderr: string;
    truncated?: boolean;
    denied?: { code: 'SANDBOX_DENIED'; deniedResource: { kind: string; value: string; operation: string }; hint?: string };
  }>;
}

function shellOuterTimeoutMs(ctx: PluginContext, args: unknown): number {
  const sec = normalizeTimeoutFor(
    (args as { timeoutSec?: number } | undefined)?.timeoutSec,
    ctx.config.get<number>('powershell.maxTimeoutSec'),
  );
  // 外层看门狗比内层 shell 超时多留 15s 宽限期，优先让内层杀进程树并返回结构化超时结果。
  return sec * 1000 + 15_000;
}

function isShellTimeoutMessage(text: string): boolean {
  return /命令执行超时|执行超时|\btimed out\b|timeout/i.test(text);
}

function shellThrownResult(
  err: unknown,
  readOnly: boolean,
  signalAborted: boolean,
): {
  ok: false;
  error: string;
  failure: { code: string; retryable: boolean; outcome: 'not_started' | 'unknown' | 'applied' };
} {
  const message = err instanceof Error ? err.message : String(err);
  if (isShellTimeoutMessage(message)) {
    return {
      ok: false,
      error:
        `${message}（超时进程树已请求终止，可能已有部分文件/构建产物变更）。` +
        '请先检查工作区当前状态再决定下一步；如需更长执行窗口请显式调大 timeoutSec 参数，或改用后台命令工具（command_start 启动、command_wait / command_output 轮询输出）避免阻塞。',
      failure: { code: 'COMMAND_TIMEOUT', retryable: true, outcome: readOnly ? 'not_started' : 'applied' },
    };
  }
  return {
    ok: false,
    error: message,
    failure: {
      code: signalAborted ? 'COMMAND_CANCELLED' : 'COMMAND_EXECUTION',
      retryable: false,
      outcome: readOnly ? 'not_started' : 'unknown',
    },
  };
}

function approvalReason(
  adapter: ShellAdapter,
  assessed: { needsApproval: boolean; reason: string },
): { needsApproval: boolean; reason: string } {
  return adapter.id === 'powershell' ? assessed : { needsApproval: true, reason: `${adapter.id} shell 命令` };
}

function executeOutput(ctx: PluginContext, r: { code: number; stdout: string; stderr: string; truncated?: boolean }, deps: ExecuteDeps) {
  const fullOutput = stripTerminalControls(r.stdout + (r.stderr.trim() ? `\n[stderr] ${r.stderr.trim()}` : ''));
  const outputBudget = clampOutputBudget(
    fullOutput,
    Math.min(deps.maxOutput, ctx.config.get<number>('shell.maxOutputChars', deps.maxOutput)),
  );
  return { combined: outputBudget.text, truncated: !!r.truncated || outputBudget.truncated };
}

function buildTool(ctx: PluginContext, deps: ExecuteDeps) {
  return {
    version: '2.0.0',
    permissions: ['process'],
    group: 'shell',
    name: 'powershell_execute',
    risk: 'high',
    costHint: 'medium',
    sideEffect: 'irreversible',
    approval: true,
    executionTimeoutMs: (args: unknown) => shellOuterTimeoutMs(ctx, args),
    limits:
      '单条命令超时默认 120s、上限默认 3600s（powershell.maxTimeoutSec 可到 86400s）；命令长度上限 shell.maxCommandLength、输出预算 shell.maxOutputChars；shell 可选 auto/powershell/cmd/bash；只读 PowerShell 命令免审批，写入/安装/删除类需审批',
    output: '{exitCode, output, truncated}；output 合并 stdout/stderr，exitCode=0 表示成功；非零退出可能已产生副作用',
    outputSchema: {
      type: 'object',
      required: ['exitCode', 'output', 'truncated'],
      properties: { exitCode: { type: 'integer' }, output: { type: 'string' }, truncated: { type: 'boolean' } },
    },
    description:
      '在本机执行 shell 命令并返回输出（工作目录锚定沙箱根；默认 PowerShell，可用 shell 参数切换 cmd/Git Bash）。' +
      '只读 PowerShell 调用免审批；写入、删除、安装、下载、重定向或非 PowerShell shell 均需用户审批。',
    parameters: {
      type: 'object',
      properties: {
        command: { type: 'string', description: '命令（默认 PowerShell；shell=cmd/bash 时为对应本机 shell 语法）' },
        timeoutSec: { type: 'number', description: '超时秒数（默认 120；默认上限 3600，配置 powershell.maxTimeoutSec 后可到 86400）' },
        shell: {
          type: 'string',
          enum: ['auto', 'powershell', 'cmd', 'bash'],
          description: '本机 shell 适配器；auto 优先 PowerShell，其次 cmd / 本机 Git Bash（仅检测已存在）',
        },
      },
      required: ['command'],
    },
    assessApproval(args: { command?: string }) {
      const command = String(args?.command ?? '').trim();
      if (!command) return { needsApproval: false, reason: '' };
      return deps.assessCommand(command);
    },
    classifySideEffect(args: { command?: string }) {
      return deps.powershellSideEffect(String(args?.command ?? '').trim());
    },
    async handler(args: { command?: string; timeoutSec?: number; shell?: ShellId | 'auto' }, tctx: ToolContext) {
      try {
        return await runShellCommand(ctx, deps, args, tctx);
      } catch (err) {
        return shellThrownResult(err, false, !!tctx.signal?.aborted);
      }
    },
  };
}

function auditApprovedCommand(tctx: ToolContext, needsApproval: boolean, command: string, reason: string): void {
  if (!needsApproval || !tctx.approved) return;
  tctx.trace
    .startStep({ traceId: tctx.traceId ?? '', turn: tctx.turn, type: 'system', name: '危险命令已获用户批准' })
    .finish({ outputSummary: `[${reason}] ${command.slice(0, 300)}` });
}

async function invokeShell(
  ctx: PluginContext,
  deps: ExecuteDeps,
  input: { command: string; timeoutSec: number; adapterId: ShellId; readOnly: boolean },
  tctx: ToolContext,
) {
  try {
    const r = await deps.run(
      input.command,
      input.timeoutSec * 1000,
      tctx.sandboxRoot,
      tctx.signal,
      !!tctx.authorization?.frameworkChangeId,
      input.adapterId,
    );
    const { combined, truncated } = executeOutput(ctx, r, deps);
    if (r.code === 0) return { ok: true, data: { exitCode: r.code, output: combined, truncated } };
    if (r.denied) {
      return {
        ok: false,
        error: `沙箱拒绝写入（SANDBOX_DENIED）：${r.denied.deniedResource.value}。已产生结构化 deniedResource，可申请最小范围提权。`,
        data: { exitCode: r.code, output: combined, truncated, sandboxDenied: r.denied },
        deniedResource: r.denied.deniedResource,
        failure: { code: 'SANDBOX_DENIED', retryable: true, outcome: 'not_started' },
      };
    }
    return {
      ok: false,
      error: `命令退出码 ${r.code}${combined ? `：\n${combined}` : ''}`,
      data: { exitCode: r.code, output: combined, truncated },
      failure: { code: 'COMMAND_EXIT_NONZERO', retryable: false, outcome: commandFailureOutcome(input.readOnly, r.stderr) },
    };
  } catch (err) {
    return shellThrownResult(err, input.readOnly, !!tctx.signal?.aborted);
  }
}

async function runShellCommand(
  ctx: PluginContext,
  deps: ExecuteDeps,
  args: { command?: string; timeoutSec?: number; shell?: ShellId | 'auto' },
  tctx: ToolContext,
) {
  function adminDenied(tctx: Pick<ToolContext, 'principal'>, action: string): string | null {
    const role = tctx.principal?.role;
    if (!role || role === 'admin') return null;
    return `需要 admin 权限：${action}（当前 principal=${role}）`;
  }

  const denied = adminDenied(tctx, '在宿主 Windows 上执行 shell');
  if (denied) return { ok: false, error: denied };
  const command = String(args.command ?? '').trim();
  if (!command) return { ok: false, error: '命令不能为空' };
  const timeoutSec = normalizeTimeoutFor(args.timeoutSec, ctx.config.get<number>('powershell.maxTimeoutSec'));
  const requestedShell = args.shell ?? ctx.config.get<ShellId | 'auto'>('shell.adapter', 'auto');
  const policy = resolveShellPolicy(command, requestedShell, ctx.config.get<number>('shell.maxCommandLength'));
  if (!policy.ok) return { ok: false, error: policy.error, ...(policy.errorCode ? { errorCode: policy.errorCode } : {}) };
  const { needsApproval, reason } = approvalReason(policy.adapter, deps.assessCommand(command));
  if (handlerNeedsApproval(tctx, needsApproval)) {
    return { ok: false, needsApproval: true, approvalSummary: `${reason}。命令: ${command.slice(0, 300)}` };
  }
  auditApprovedCommand(tctx, needsApproval, command, reason);
  return invokeShell(ctx, deps, { command, timeoutSec, adapterId: policy.adapter.id, readOnly: !needsApproval }, tctx);
}

export function registerPowershellExecuteTool(ctx: PluginContext, deps: ExecuteDeps): void {
  ctx.register({
    kind: 'tool',
    tool: buildTool(ctx, deps) as Parameters<PluginContext['register']>[0] extends { tool: infer T } ? T : never,
  });
}
