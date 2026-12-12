/**
 * server/tests/workspaces-switch.spec.ts —— 工作区切换必须持久化
 *
 * 回归：/api/workspaces/switch 曾用 kernel.config.set（只改内存），重启后回到旧工作区。
 * 这里用临时 config.json 挂真实 Config，验证切换写入文件且新实例能读回。
 */
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, test } from 'node:test';
import express from 'express';
import { EventBus } from '../../kernel/bus';
import { Config } from '../../kernel/config';
import type { RouteDeps } from '../routes/shared';
import { registerWorkspaceRoutes } from '../routes/workspaces';

const root = mkdtempSync(join(tmpdir(), 'mh-workspace-switch-'));
const projectPath = join(root, 'project', 'demo-app');
const configPath = join(root, 'config.json');
let server: Server;
let base = '';
let config: Config;

before(async () => {
  mkdirSync(projectPath, { recursive: true });
  config = new Config(new EventBus(), { sandboxRoot: join(root, 'old-root') }, configPath);
  const store = {
    listWorkspaces: () => [{ id: 'p1', path: projectPath, name: '示例项目', createdAt: 1 }],
    addWorkspace: () => ({ id: 'p1', path: projectPath, name: '示例项目', createdAt: 1 }),
    removeWorkspace: () => true,
  };
  const app = express();
  app.use(express.json());
  registerWorkspaceRoutes(app, {
    kernel: { rootDir: root, config, paths: { data: join(root, 'data') } },
    store,
  } as unknown as RouteDeps);
  server = createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
});

after(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

describe('工作区切换持久化', () => {
  test('switch 写入 config.json，模拟重启后仍是同一工作区', async () => {
    const response = await fetch(`${base}/api/workspaces/switch`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ path: projectPath }),
    });
    assert.equal(response.status, 200);
    assert.equal(config.get('sandboxRoot'), projectPath);
    assert.equal(
      (JSON.parse(readFileSync(configPath, 'utf8')) as { sandboxRoot?: string }).sandboxRoot,
      projectPath,
      'switch 必须同步写入 config.json',
    );

    const restarted = new Config(new EventBus(), { sandboxRoot: join(root, 'old-root') }, configPath);
    assert.equal(restarted.get('sandboxRoot'), projectPath, '新进程从 config.json 读回切换后的工作区');
  });

  test('未登记路径仍拒绝，且不会污染已持久化的当前工作区', async () => {
    const before = config.get('sandboxRoot');
    const response = await fetch(`${base}/api/workspaces/switch`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ path: join(root, 'not-registered') }),
    });
    assert.equal(response.status, 400);
    assert.equal(config.get('sandboxRoot'), before);
  });
});
