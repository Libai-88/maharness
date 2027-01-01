/**
 * scripts/desktop-sidecar.ts —— maharness 桌面壳专用后端入口。
 *
 * 与 bin/maharness.js 的区别：不打开浏览器、不做端口探测/清孤儿（桌面壳负责选端口与进程树回收），
 * 只启动服务并通过 stdin 接收桌面壳的优雅关闭指令；桌面壳异常退出导致 stdin EOF 时同样自动收尾。
 */
import { createInterface } from 'node:readline';
import { startServer } from '../server/index';
import { installCompiledPluginRuntime } from '../server/startup/compiled-plugins';
import { startupMark } from '../server/startup/profile';

let shuttingDown = false;

async function shutdown(close: () => Promise<void>, code = 0): Promise<void> {
  if (shuttingDown) return;
  shuttingDown = true;
  try {
    await close();
  } catch (error) {
    console.error('[desktop-sidecar] 关闭失败:', error instanceof Error ? error.message : String(error));
    code = 1;
  } finally {
    process.exit(code);
  }
}

async function main(): Promise<void> {
  if (process.env.MAHARNESS_BUNDLED_SIDECAR === '1') installCompiledPluginRuntime();
  startupMark('desktop-sidecar:entry');
  const server = await startServer();
  startupMark('desktop-sidecar:server-ready');
  const stop = () => void shutdown(server.close);
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
  const rl = createInterface({ input: process.stdin, crlfDelay: Infinity });
  rl.on('line', (line) => {
    if (line.trim() === 'shutdown') stop();
  });
  rl.on('close', stop);
  console.log('[desktop-sidecar] 桌面壳连接就绪');
}

main().catch((error) => {
  console.error('[desktop-sidecar] 启动失败:', error instanceof Error ? error.message : String(error));
  process.exit(1);
});
