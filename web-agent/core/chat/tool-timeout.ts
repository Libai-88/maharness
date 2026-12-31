import type { ToolResult } from '../../kernel/plugin-api';
import { classifyError } from './agent-runtime';

/** 外层工具看门狗超时专用错误：区别于外部 signal 主动取消，避免超时后被误判为 TOOL_INTERRUPTED。 */
export class ToolTimeoutError extends Error {
  constructor(readonly timeoutMs: number) {
    super(`工具执行超时（${timeoutMs / 1000}s）`);
    this.name = 'ToolTimeoutError';
  }
}

/**
 * handler reject / 看门狗超时统一转 ToolResult（供 ToolExecutor catch 调用，保持主循环函数精简）。
 * - 超时：code=TOOL_TIMEOUT，retryable=false（底层不自动重放超时调用，避免再叠加 300ms 重试拖慢并行批；交由模型显式加大超时或转后台），非只读 outcome=unknown 如实入账但回喂模型自查而非杀 run；
 * - 外部中止/异常：保持 TOOL_INTERRUPTED / TOOL_EXECUTION 原有语义。
 */
export function thrownToolResult(
  err: unknown,
  toolName: string,
  timeoutMs: number,
  replaySafeEffect: boolean,
  handlerStarted: boolean,
  acAborted: boolean,
): ToolResult {
  if (err instanceof ToolTimeoutError) {
    return {
      ok: false,
      error:
        `${toolName} 工具执行超时（${Math.round(timeoutMs / 1000)}s，已请求中止本次调用）。` +
        '副作用可能部分发生：请先用只读方式检查当前文件与进程状态，勿盲目重放写操作；需要更长时间时请显式增大工具超时参数（如 timeoutSec）或拆小任务；长耗时命令建议改用后台命令工具（若环境提供 command_start / command_output / command_wait）执行并轮询。',
      failure: { code: 'TOOL_TIMEOUT', retryable: false, outcome: replaySafeEffect ? 'not_started' : 'unknown' },
    };
  }
  return {
    ok: false,
    error: err instanceof Error ? err.message : String(err),
    failure: {
      code: acAborted || classifyError(err).category === 'aborted' ? 'TOOL_INTERRUPTED' : 'TOOL_EXECUTION',
      retryable: replaySafeEffect && classifyError(err).retryable,
      outcome: replaySafeEffect || !handlerStarted ? 'not_started' : 'unknown',
    },
  };
}
