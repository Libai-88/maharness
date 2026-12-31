/**
 * Provider 请求守卫：空闲超时（idle timeout）而不是整段请求总时长。
 *
 * 流式生成（尤其 reasoning 模型）单次响应可持续数分钟；按总时长 120s 一刀切会把
 * 正常的长回答误杀成 REQUEST_TIMEOUT。这里改为：
 * - 发出请求后开始计时（等响应头也受约束）；
 * - 每收到一块流数据调用 touch() 续期；
 * - 空闲超过 timeoutMs 才中止，并能区分「空闲超时」与「外部取消」。
 */
export interface RequestGuard {
  signal: AbortSignal;
  /** 收到响应数据后调用：重置空闲计时器。 */
  touch(): void;
  /** 请求/流结束：清理计时器与外部信号监听。 */
  dispose(): void;
  /** 是否因空闲超时触发中止（与外部取消区分）。 */
  timedOut(): boolean;
}

export function createRequestGuard(signal: AbortSignal | undefined, timeoutMs: number): RequestGuard {
  const controller = new AbortController();
  let timedOut = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const arm = () => {
    if (timer !== undefined) clearTimeout(timer);
    timer = setTimeout(
      () => {
        timedOut = true;
        controller.abort();
      },
      Math.max(1, timeoutMs),
    );
    timer.unref?.();
  };
  const onAbort = () => controller.abort();
  if (signal) {
    if (signal.aborted) controller.abort();
    else signal.addEventListener('abort', onAbort, { once: true });
  }
  arm();
  return {
    signal: controller.signal,
    touch: arm,
    dispose: () => {
      if (timer !== undefined) clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
    },
    timedOut: () => timedOut,
  };
}

/** 兼容一次性请求调用方：只等响应头、不读取流的单次超时信号。 */
export function providerRequestSignal(signal: AbortSignal | undefined, timeoutMs: number): AbortSignal {
  return createRequestGuard(signal, timeoutMs).signal;
}
