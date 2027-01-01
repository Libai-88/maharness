/**
 * server/startup/cli.ts —— 直接运行入口的进程生命周期（信号、页面感知自动停止）。
 * 仅由 server/index.ts 在「作为主模块直接执行」时调用，嵌入测试不会进入这里。
 */
import type { ClientTracker } from '../client-tracker';

interface StandaloneHandle {
  tracker: ClientTracker;
  runs: { active: Map<unknown, unknown> };
  close: () => Promise<void>;
}

/** 页面感知自动停止：前端唯一常驻连接（/api/events SSE）全部断开超过阈值后优雅退出。 */
function startIdleWatcher(handle: StandaloneHandle, isShuttingDown: () => boolean, shutdown: () => void): NodeJS.Timeout {
  const defaultIdle = Number(process.env.AUTO_STOP_IDLE_MS ?? 30_000);
  const idleTimer = setInterval(() => {
    if (isShuttingDown()) return;
    const limit = Number(process.env.AUTO_STOP_IDLE_MS ?? defaultIdle);
    if (!(limit > 0)) return; // 0/负值 = 关闭自动停止
    // M3：活跃 run 期间不允许自动停止——只重置空闲基准，不清除计时、不中断 run。
    if (handle.runs.active.size > 0) {
      handle.tracker.resetIdle();
      return;
    }
    const idle = handle.tracker.idleMs();
    if (idle > limit) {
      console.log(`\n[server] 前端页面已关闭 ${Math.round(idle / 1000)}s（阈值 ${Math.round(limit / 1000)}s），后端自动停止`);
      shutdown();
    }
  }, 5000);
  idleTimer.unref();
  return idleTimer;
}

/** 绑定 SIGINT/SIGTERM 与空闲自动停止；启动失败时维持非零退出码（L6）。 */
export async function runStandalone(start: () => Promise<StandaloneHandle>): Promise<void> {
  try {
    const handle = await start();
    let shuttingDown = false;
    const shutdown = () => {
      if (shuttingDown) return;
      shuttingDown = true;
      console.log('\n 正在关闭…');
      void handle.close().then(
        () => process.exit(0),
        (error: unknown) => {
          console.error('关闭失败:', error instanceof Error ? error.message : String(error));
          process.exit(1);
        },
      );
    };
    process.on('SIGINT', shutdown);
    process.on('SIGTERM', shutdown);
    startIdleWatcher(handle, () => shuttingDown, shutdown);
  } catch (err) {
    console.error('启动失败:', err instanceof Error ? err.message : String(err));
    process.exit(1);
  }
}
