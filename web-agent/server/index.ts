/**
 * server/index.ts —— HTTP 服务入口（只做启动编排）。
 * 启动内核/数据库 → 安装中间件 → 注册路由 → 静态托管前端 → 监听端口。
 * 具体装配拆在 startup/{bootstrap,env-watcher,cli}.ts 与 http/{api-token,request-guards}.ts；
 * 本文件保留既有导出名（token 门、租户解析、startServer）以兼容测试与桌面端 sidecar。
 */
import dotenv from 'dotenv';
import { once } from 'node:events';
import { readFileSync } from 'node:fs';
import { createServer as createHttpServer } from 'node:http';
import { createServer as createHttpsServer } from 'node:https';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import express from 'express';
import { ServerLifecycle } from './lifecycle';
import { registerApiAuthorization } from './http/authorization';
import { registerMaintenanceRoutes } from './routes/maintenance';
import { registerTenantBackupRoutes } from './routes/tenant-backups';
import { startLoopbackBridge } from './mcp-loopback/bridge-host';
import { registerRoutes, refreshChatProviders, refreshChatPersonas } from './routes';
import { requestErrorHandler } from './http/error-handler';
import { ClientTracker } from './client-tracker';
import { Scheduler } from './scheduler';
import { mountUi } from './ui-static';
import { recoverOrphanedApprovals } from './approval-recovery';
import { CredentialFailureLimiter } from './security-policy';
import { createApiTokenGuard } from './http/api-token';
import {
  installPluginApi,
  installResponseEnvelope,
  installSecurityRoutes,
  installSourceGuards,
  installTenantScope,
} from './http/request-guards';
import { bootstrapRuntime, type RuntimeBootstrap } from './startup/bootstrap';
import { watchEnvFile } from './startup/env-watcher';
import { runStandalone } from './startup/cli';
import { startupMark, startupSpan } from './startup/profile';

// 兼容旧导入路径：token 门与租户解析的公共出口仍在 server/index.ts。
export {
  MUTATION_TOKEN_HEADER,
  TENANT_HEADER,
  createApiTokenGuard,
  readonlyApiToken,
  readonlyTenant,
  requiredApiToken,
  tenantFromRequest,
} from './http/api-token';

dotenv.config(); // 启动时读取 .env（初始快照；后续由 watchEnvFile 热更新）

export async function startServer(): Promise<{
  kernel: RuntimeBootstrap['kernel'];
  app: express.Express;
  server: ReturnType<express.Express['listen']>;
  tracker: ClientTracker;
  store: RuntimeBootstrap['store'];
  closeEnvWatcher: () => void;
  runs: import('./run-service').RunService;
  close: () => Promise<void>;
}> {
  const lifecycle = new ServerLifecycle();
  try {
    return await startServerResources(lifecycle);
  } catch (error) {
    try {
      await lifecycle.close();
    } catch (cleanupError) {
      throw new AggregateError([error, cleanupError], 'Server startup and cleanup failed', { cause: error });
    }
    throw error;
  }
}

/** 按固定顺序安装请求级中间件：错误外壳 → 来源校验 → 租户 → token 门 → 授权 → 安全姿态。 */
function installMiddleware(app: express.Express, runtime: RuntimeBootstrap): void {
  const { port, deployConfig, kernel, store, keyInfo } = runtime;
  installResponseEnvelope(app, kernel);
  installSourceGuards(app, { port, deployConfig, kernel, store });
  installTenantScope(app, store);
  app.use('/api', createApiTokenGuard(kernel, store, new CredentialFailureLimiter(), deployConfig));
  registerApiAuthorization(app);
  installSecurityRoutes(app, { kernel, store, deployConfig, keyInfo });
}

interface RegisteredRoutes {
  tracker: ClientTracker;
  scheduler: Scheduler;
  runs: import('./run-service').RunService;
  closeStreams: () => void;
}

/** 注册业务路由、维护/租户备份路由、loopback 桥与插件 API。 */
function installRoutes(app: express.Express, runtime: RuntimeBootstrap, lifecycle: ServerLifecycle): RegisteredRoutes {
  const { rootDir, kernel, store, keyInfo } = runtime;
  const tracker = new ClientTracker(); // 前端页面存活跟踪（/api/events 连接登记）
  const scheduler = new Scheduler(store, { file: join(kernel.paths.data, 'schedules.json') });
  const recovered = recoverOrphanedApprovals(store, undefined);
  if (recovered.orphaned) console.log(`[approvals] 重启清理 ${recovered.orphaned} 条未决审批；任务由用户手动恢复`);
  const { runs, closeStreams } = registerRoutes(app, kernel, store, tracker, scheduler, lifecycle);
  registerMaintenanceRoutes(app, store, kernel.paths.dbFile, lifecycle, { activeRuns: () => runs.active.size });
  registerTenantBackupRoutes(app, store, {
    base: kernel.config.get<string>('sandboxRoot', kernel.rootDir),
    dataDir: kernel.paths.data,
    masterKey: keyInfo.key,
    lifecycle,
  });
  startLoopbackBridge({ enabled: process.env.MAHARNESS_MCP_LOOPBACK === '1', kernel, store, runs, lifecycle });
  lifecycle.defer(() => scheduler.shutdown());
  installPluginApi(app, kernel);
  // 未命中的 API 也使用同一错误契约；非 API 请求继续交给静态托管/SPA fallback。
  app.use('/api', (_req, res, next) => {
    if (res.headersSent) return next();
    res.status(404).json({ error: '接口不存在' });
  });
  app.use(requestErrorHandler); // 兜底错误处理：handler 异常返回 500 而非进程崩溃
  mountUi(app, join(rootDir, 'ui', 'dist')); // 生产：托管前端构建产物（SPA fallback）
  return { tracker, scheduler, runs, closeStreams };
}

/** 创建 HTTP/HTTPS 服务并监听；返回 server 与停止调度器的钩子。 */
async function listen(
  app: express.Express,
  runtime: RuntimeBootstrap,
  scheduler: Scheduler,
  closeStreams: () => void,
  lifecycle: ServerLifecycle,
): Promise<{ server: ReturnType<express.Express['listen']>; stopScheduler: () => void }> {
  const { port } = runtime;
  const { tls, bindHost } = runtime.deployConfig;
  const server = tls ? createHttpsServer({ cert: readFileSync(tls.cert), key: readFileSync(tls.key) }, app) : createHttpServer(app);
  lifecycle.defer(() => closeHttpServer(server, closeStreams));
  await once(server.listen(port, bindHost), 'listening');
  server.on('error', (err) => console.error('[server] 运行期错误:', err.message));
  const address = tls ? `https://<host>:${port} (${bindHost})` : `http://localhost:${port}`;
  console.log(`\n  Web Agent 已启动: ${address}`);
  console.log(`  沙箱根目录: ${runtime.kernel.config.get<string>('sandboxRoot', runtime.kernel.rootDir)}\n`);
  scheduler.start();
  const stopScheduler = () => scheduler.stop();
  server.once('close', stopScheduler);
  return { server, stopScheduler };
}

async function startServerResources(lifecycle: ServerLifecycle) {
  const runtime = await startupSpan('server:bootstrap', () => bootstrapRuntime(lifecycle));
  const { kernel, store } = runtime;
  refreshChatProviders(kernel, store); // 以 DB 配置热注入对话服务
  refreshChatPersonas(kernel, store); // 以 DB 人设热注入对话服务
  const app = express();
  installMiddleware(app, runtime);
  const { tracker, scheduler, runs, closeStreams } = await startupSpan('server:routes', async () => installRoutes(app, runtime, lifecycle));
  const closeEnvWatcher = watchEnvFile(kernel, lifecycle);
  const { server, stopScheduler } = await startupSpan('server:listen', () => listen(app, runtime, scheduler, closeStreams, lifecycle));
  startupMark('server:ready');
  const close = () => {
    stopScheduler();
    closeEnvWatcher();
    return lifecycle.close();
  };
  return { kernel, app, server, tracker, store, closeEnvWatcher, runs, close };
}

async function closeHttpServer(server: ReturnType<express.Express['listen']>, closeStreams: () => void): Promise<void> {
  const closed = new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => server.closeAllConnections(), 5_000);
    timer.unref();
    server.close((error) => {
      clearTimeout(timer);
      if (error && (error as NodeJS.ErrnoException).code !== 'ERR_SERVER_NOT_RUNNING') reject(error);
      else resolve();
    });
  });
  try {
    closeStreams();
  } finally {
    server.closeIdleConnections();
    await closed;
  }
}

// 直接运行（tsx server/index.ts）
// L4：精确比较入口模块（includes 会把「路径恰好包含该子串的模块」误判为入口）
if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  await runStandalone(startServer);
}
