/**
 * 启动期分段计时（仅 MAHARNESS_PROFILE_STARTUP=1 时输出，默认零日志零开销）。
 * 用于定位桌面 sidecar 的模块加载、插件启动、数据库与路由装配各自耗时。
 */
export function startupMark(label: string): void {
  if (process.env.MAHARNESS_PROFILE_STARTUP !== '1') return;
  const rss = Math.round(process.memoryUsage.rss() / 1024 / 1024);
  console.log(`[startup] ${label} @${Math.round(performance.now())}ms rss=${rss}MB`);
}

export async function startupSpan<T>(label: string, run: () => Promise<T>): Promise<T> {
  startupMark(`${label}:begin`);
  try {
    return await run();
  } finally {
    startupMark(`${label}:end`);
  }
}
