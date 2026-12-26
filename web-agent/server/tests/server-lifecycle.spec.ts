/**
 * server/tests/server-lifecycle.spec.ts —— 服务生命周期回归
 * 覆盖 ServerLifecycle 逆序 / 幂等 / 单回调失败仍清理其余，
 * 以及真实 startServer 在「端口占用失败」与「成功启动后关闭」两条路径下的资源释放。
 * 全程使用临时 root/data/plugins/workspace，不读写生产数据，也不触发 provider 调用。
 */
import { after, describe, test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer, request } from 'node:http';
import { setImmediate } from 'node:timers/promises';
import { Server as NetServer } from 'node:net';
import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Kernel } from '../../kernel';
import { Store } from '../db';
import { ServerLifecycle } from '../lifecycle';

// 保存原型原方法：观察用 mock 一律包一层原实现，测试结束后校验原型已恢复。
const originalKernelStop = Kernel.prototype.stop;
const originalStoreClose = Store.prototype.close;
const originalServerClose = NetServer.prototype.close;

// ---- 进程级环境隔离：保存全部会被改写的 env，结束后逐一恢复 ----
const ENV_KEYS = [
  'AGENT_ROOT',
  'PORT',
  'AGENT_DATA_DIR',
  'AGENT_USER_PLUGINS_DIR',
  'SANDBOX_ROOT',
  'MAHARNESS_MODE',
  'MAHARNESS_API_TOKEN',
  'MAHARNESS_READONLY_TOKEN',
  'MAHARNESS_TLS_CERT',
  'MAHARNESS_TLS_KEY',
  'MAHARNESS_BIND',
  'MAHARNESS_SECRET_KEY_ACL',
] as const;
const savedEnv = new Map<string, string | undefined>();
for (const key of ENV_KEYS) savedEnv.set(key, process.env[key]);

// 空 root 使 core 插件集为空；data/plugins/workspace 显式建好供 DB、插件目录与沙箱使用。
const root = mkdtempSync(join(tmpdir(), 'mh-server-lifecycle-'));
const dataDir = join(root, 'data');
const pluginsDir = join(root, 'plugins');
const workspaceDir = join(root, 'workspace');
for (const dir of [dataDir, pluginsDir, workspaceDir]) mkdirSync(dir, { recursive: true });

after(() => {
  assert.equal(Kernel.prototype.stop, originalKernelStop, 'Kernel.prototype.stop mock 应已恢复');
  assert.equal(Store.prototype.close, originalStoreClose, 'Store.prototype.close mock 应已恢复');
  assert.equal(NetServer.prototype.close, originalServerClose, 'NetServer.prototype.close mock 应已恢复');
  for (const [key, value] of savedEnv) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  try {
    rmSync(root, { recursive: true, force: true });
  } catch {
    /* Windows 偶发句柄迟释放，不影响断言 */
  }
});

/** startServer 每次调用都重新读取这些 env；动态 import 前无需抢占模块加载时机。 */
const { startServer } = await import('../index');

function setServerEnv(port: number): void {
  process.env.AGENT_ROOT = root;
  process.env.PORT = String(port);
  process.env.AGENT_DATA_DIR = dataDir;
  process.env.AGENT_USER_PLUGINS_DIR = pluginsDir;
  process.env.SANDBOX_ROOT = workspaceDir;
  process.env.MAHARNESS_MODE = 'local';
  process.env.MAHARNESS_SECRET_KEY_ACL = '0'; // 单测不碰真实 ACL（icacls 只在真实数据目录跑）
  delete process.env.MAHARNESS_API_TOKEN;
  delete process.env.MAHARNESS_READONLY_TOKEN;
  delete process.env.MAHARNESS_TLS_CERT;
  delete process.env.MAHARNESS_TLS_KEY;
  delete process.env.MAHARNESS_BIND;
}

/** 取一个空闲端口（bind 0 → 记下端口 → 立刻释放给 startServer）。 */
async function freePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as { port: number }).port;
  await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
  return port;
}

function describeError(error: unknown): string {
  if (error instanceof AggregateError) return `${error.message}: [${error.errors.map(describeError).join('; ')}]`;
  if (error instanceof Error) return `${error.name}: ${error.message}`;
  return String(error);
}

/** 启动失败的根因 code：允许 startServer 包一层 AggregateError，但仍要能看到 EADDRINUSE。 */
function rootCauseCode(error: unknown): string | undefined {
  if (error instanceof AggregateError) {
    for (const item of error.errors) {
      const code = rootCauseCode(item);
      if (code) return code;
    }
    return undefined;
  }
  const code = (error as NodeJS.ErrnoException | undefined)?.code;
  return typeof code === 'string' ? code : undefined;
}

/** 观察真实资源释放：保留原实现以保证临时目录可回收，只记录调用次数/实例。 */
function watchResourceCleanup(t: TestContext) {
  const kernelStops: Kernel[] = [];
  const storeCloses: Store[] = [];
  const serverCloses: NetServer[] = [];
  t.mock.method(Kernel.prototype, 'stop', async function (this: Kernel) {
    kernelStops.push(this);
    return originalKernelStop.call(this);
  });
  t.mock.method(Store.prototype, 'close', function (this: Store) {
    storeCloses.push(this);
    return originalStoreClose.call(this);
  });
  t.mock.method(NetServer.prototype, 'close', function (this: NetServer, callback?: (err?: Error) => void) {
    serverCloses.push(this);
    return originalServerClose.call(this, callback);
  });
  return { kernelStops, storeCloses, serverCloses };
}

describe('ServerLifecycle', () => {
  test('defer 按注册逆序释放，close 幂等且共享同一次完成结果', async () => {
    const lifecycle = new ServerLifecycle();
    const order: string[] = [];
    lifecycle.defer(() => {
      order.push('first');
    });
    lifecycle.defer(async () => {
      order.push('second');
    });
    lifecycle.defer(() => {
      order.push('third');
    });

    const first = lifecycle.close();
    const second = lifecycle.close();
    assert.equal(first, second, '重复 close 必须复用同一个 Promise');
    await Promise.all([first, second]);
    assert.deepEqual(order, ['third', 'second', 'first']);
    assert.throws(
      () =>
        lifecycle.defer(() => {
          order.push('too-late');
        }),
      /Server lifecycle is closing/,
      '关闭过程中不得再注册清理项',
    );
    assert.deepEqual(order, ['third', 'second', 'first'], '清理项只执行一次');
  });

  test('清理器同步重入 close 时共享同一个关闭流程', async () => {
    const lifecycle = new ServerLifecycle();
    let nested: Promise<void> | undefined;
    let calls = 0;
    lifecycle.defer(() => {
      calls++;
      if (calls === 1) nested = lifecycle.close();
      assert.throws(() => lifecycle.defer(() => {}), /Server lifecycle is closing/);
    });
    const closing = lifecycle.close();
    await closing;
    assert.equal(nested, closing);
    assert.equal(calls, 1);
  });

  test('单个回调抛错不阻断其余清理，错误以 AggregateError 汇总', async () => {
    const lifecycle = new ServerLifecycle();
    const order: string[] = [];
    lifecycle.defer(() => {
      order.push('a');
    });
    lifecycle.defer(() => {
      order.push('b');
      throw new Error('boom-b');
    });
    lifecycle.defer(async () => {
      order.push('c');
    });

    await assert.rejects(lifecycle.close(), (error: unknown) => {
      assert.ok(error instanceof AggregateError, `期望 AggregateError，实际 ${describeError(error)}`);
      assert.equal(error.message, 'Server resource cleanup failed');
      assert.equal(error.errors.length, 1);
      assert.equal((error.errors[0] as Error).message, 'boom-b');
      return true;
    });
    assert.deepEqual(order, ['c', 'b', 'a'], '失败回调之后的清理项仍必须执行');
    await assert.rejects(lifecycle.close(), /Server resource cleanup failed/, '重复 close 复用同一次失败结果');
    assert.deepEqual(order, ['c', 'b', 'a'], '重复 await 不重放清理');
  });
});

describe('startServer 生命周期', () => {
  test('端口占用失败时关闭 Kernel/Store 与本次创建的监听器', async (t) => {
    const { kernelStops, storeCloses, serverCloses } = watchResourceCleanup(t);

    // 先占住一个端口，再让 startServer 读 PORT 命中 EADDRINUSE。
    const blocker = createServer();
    await new Promise<void>((resolve) => blocker.listen(0, '127.0.0.1', resolve));
    const occupiedPort = (blocker.address() as { port: number }).port;
    setServerEnv(occupiedPort);

    let thrown: unknown;
    try {
      await startServer();
    } catch (error) {
      thrown = error;
    }
    assert.ok(thrown, '端口占用时 startServer 必须 reject');
    assert.equal(rootCauseCode(thrown), 'EADDRINUSE', `启动错误根因应为 EADDRINUSE：${describeError(thrown)}`);
    assert.equal(kernelStops.length, 1, `kernel.stop 应被调用一次：${describeError(thrown)}`);
    assert.equal(storeCloses.length, 1, `store.close 应被调用一次：${describeError(thrown)}`);
    assert.ok(serverCloses.length >= 1, '本次创建的 HTTP 监听器也应执行 close');
    assert.equal(blocker.listening, true, '不能误关占用端口的第三方监听器');

    await new Promise<void>((resolve) => blocker.close(() => resolve()));
    assert.equal(thrown instanceof AggregateError, false, `启动失败不应被清理失败污染：${describeError(thrown)}`);
  });

  test('关闭时主动结束 SSE，并在关闭数据库前写入断开审计', async (t) => {
    const port = await freePort();
    setServerEnv(port);
    const started = await startServer();
    try {
      const forced = t.mock.method(started.server, 'closeAllConnections');
      let disconnected = 0;
      t.mock.method(started.store, 'close', () => {
        disconnected = started.store.listAuthorizationAudit().filter((row) => row.outcome === 'disconnected').length;
        originalStoreClose.call(started.store);
      });
      const opened = await fetch(`http://127.0.0.1:${port}/api/events`);
      assert.equal(opened.status, 200);
      assert.equal(started.tracker.size, 1);
      const [body] = await Promise.all([opened.text(), started.close()]);
      assert.match(body, /: connection /);
      assert.equal(forced.mock.callCount(), 0);
      assert.equal(started.tracker.size, 0);
      assert.equal(disconnected, 1);
    } finally {
      await started.close();
    }
  });

  test('热备份客户端断开后，服务仍等待备份再关闭数据库', async (t) => {
    const { storeCloses } = watchResourceCleanup(t);
    const port = await freePort();
    setServerEnv(port);
    const started = await startServer();
    let markEntered!: () => void;
    const entered = new Promise<void>((resolve) => {
      markEntered = resolve;
    });
    let release!: () => void;
    const backup = new Promise<void>((resolve) => {
      release = resolve;
    });
    t.mock.method(started.store, 'backupTo', () => {
      markEntered();
      return backup;
    });
    const client = request(`http://127.0.0.1:${port}/api/maintenance/db/backup`, { method: 'POST' });
    client.on('error', () => {});
    try {
      client.end();
      await Promise.race([
        entered,
        once(client, 'close').then(() => {
          throw new Error('Backup did not start');
        }),
      ]);
      const closed = new Promise<void>((resolve) => client.once('close', resolve));
      client.destroy();
      await closed;
      const httpClosed = once(started.server, 'close');
      const closing = started.close();
      await httpClosed;
      await setImmediate();
      assert.equal(storeCloses.length, 0);
      release();
      await closing;
      assert.equal(storeCloses.length, 1);
    } finally {
      client.destroy();
      release();
      await started.close();
    }
  });

  test('同一端口和数据目录反复启停，不累积监听器并保留会话', async (t) => {
    const port = await freePort();
    const { kernelStops, storeCloses, serverCloses } = watchResourceCleanup(t);
    setServerEnv(port);
    const exitListeners = process.listeners('exit');
    let sessionId: string | undefined;

    for (let cycle = 1; cycle <= 3; cycle++) {
      const started = await startServer();
      try {
        assert.equal(started.kernel.rootDir, root);
        assert.equal((started.server.address() as { port: number }).port, port);
        const response = await fetch(`http://127.0.0.1:${port}/api/security`);
        assert.equal(response.status, 200);
        await response.json();
        if (sessionId) assert.equal(started.store.getSession(sessionId)?.id, sessionId);
        else sessionId = started.store.createSession('test-model', '').id;
      } finally {
        const closing = started.close();
        assert.equal(started.close(), closing);
        await closing;
      }
      assert.equal(started.server.listening, false);
      assert.equal(kernelStops.length, cycle);
      assert.equal(storeCloses.length, cycle);
      assert.equal(serverCloses.length, cycle);
      assert.deepEqual(process.listeners('exit'), exitListeners);
    }
    rmSync(dataDir, { recursive: true, force: true });
    assert.equal(existsSync(join(dataDir, 'agent.db')), false);
  });

  test('插件释放出错仍清理追踪监听器和数据库，之后可重启', async (t) => {
    const { storeCloses } = watchResourceCleanup(t);
    setServerEnv(await freePort());
    const exitListeners = process.listeners('exit');
    const started = await startServer();
    const dispose = started.kernel.plugins.dispose.bind(started.kernel.plugins);
    const fault = new Error('plugin disposal fault');
    t.mock.method(started.kernel.plugins, 'dispose', async () => {
      await dispose();
      throw fault;
    });
    await assert.rejects(started.close(), (error: unknown) => {
      assert.ok(error instanceof AggregateError);
      assert.deepEqual(error.errors, [fault]);
      return true;
    });
    assert.equal(started.server.listening, false);
    assert.deepEqual(storeCloses, [started.store]);
    assert.deepEqual(process.listeners('exit'), exitListeners);
    const restarted = await startServer();
    await restarted.close();
    assert.deepEqual(storeCloses, [started.store, restarted.store]);
    assert.deepEqual(process.listeners('exit'), exitListeners);
  });
});
