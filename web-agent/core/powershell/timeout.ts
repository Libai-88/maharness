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
