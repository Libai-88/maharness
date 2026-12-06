/** 单条命令默认超时：构建/测试类命令需要比旧 15s 更长的窗口。 */
export const DEFAULT_TIMEOUT_SEC = 120;
/** 单条命令硬上限：不是任务 deadline，只限制一次工具调用。 */
export const MAX_TIMEOUT_SEC = 3600;

/** 把模型给的 timeoutSec 归一化到 [1, MAX_TIMEOUT_SEC]；缺省/非法值回落到 120s。 */
export function normalizeTimeoutSec(value: unknown): number {
  const sec = Number(value);
  if (!Number.isFinite(sec) || sec <= 0) return DEFAULT_TIMEOUT_SEC;
  return Math.min(Math.max(Math.round(sec), 1), MAX_TIMEOUT_SEC);
}

/** 命令已退出但退出码非零时的副作用判定。
 *  解析错误说明命令根本没跑，标 not_started；其余非零退出可能已产生部分副作用，
 *  标 applied 让当前 run 把错误回给模型自查，而不是按「结果未知」直接终止任务。 */
export function commandFailureOutcome(readOnly: boolean, stderr: string): 'not_started' | 'applied' {
  return readOnly || /ParserError|MissingEndParenthesis|MissingEndCurlyBrace|UnexpectedToken|TerminatorExpected/i.test(stderr)
    ? 'not_started'
    : 'applied';
}
