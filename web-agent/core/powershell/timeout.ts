/** 单条命令默认超时：构建/测试类命令需要比旧 15s 更长的窗口。 */
export const DEFAULT_TIMEOUT_SEC = 120;
/** 单条命令默认硬上限：不是任务 deadline，只限制一次工具调用。 */
export const MAX_TIMEOUT_SEC = 3600;
/** 官方 FreeHand 的 bash_timeout_s 上限；需显式配置 powershell.maxTimeoutSec 才放开。 */
export const HARD_TIMEOUT_SEC = 86_400;

/** 把模型给的 timeoutSec 归一化到 [1, maxSec]；缺省/非法值回落到 120s。 */
export function normalizeTimeoutSec(value: unknown, maxSec = MAX_TIMEOUT_SEC): number {
  const sec = Number(value);
  if (!Number.isFinite(sec) || sec <= 0) return DEFAULT_TIMEOUT_SEC;
  const cap = Number.isFinite(maxSec) && maxSec > 0 ? Math.round(maxSec) : MAX_TIMEOUT_SEC;
  return Math.min(Math.max(Math.round(sec), 1), Math.max(1, cap));
}

/** 配置了 powershell.maxTimeoutSec 时按其放开（封顶 24h），否则保持 3600s 默认。 */
export function normalizeTimeoutFor(value: unknown, configuredMax?: unknown): number {
  const max = Number(configuredMax);
  const cap = Number.isFinite(max) && max > 0 ? Math.min(Math.round(max), HARD_TIMEOUT_SEC) : MAX_TIMEOUT_SEC;
  return normalizeTimeoutSec(value, cap);
}

/** 命令已退出但退出码非零时的副作用判定。
 *  解析错误说明命令根本没跑，标 not_started；其余非零退出可能已产生部分副作用，
 *  标 applied 让当前 run 把错误回给模型自查，而不是按「结果未知」直接终止任务。 */
export function commandFailureOutcome(readOnly: boolean, stderr: string): 'not_started' | 'applied' {
  return readOnly || /ParserError|MissingEndParenthesis|MissingEndCurlyBrace|UnexpectedToken|TerminatorExpected/i.test(stderr)
    ? 'not_started'
    : 'applied';
}
