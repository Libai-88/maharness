/** 文件写接口与 Agent 工具共用双基座保护：项目父目录作为沙箱时不能写核心源码。 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Express } from 'express';
import { resetCoreEditGuard } from '../../kernel/sandbox';
import { registerFileRoutes } from '../routes/files';
import type { RouteDeps } from '../routes/shared';

type Handler = (req: unknown, res: unknown) => unknown;
type CallResult = { status: number; body: unknown };

function fileWriteHandler(deps: RouteDeps): (path: string, content: string) => CallResult {
  const handlers = new Map<string, Handler>();
  const app = {
    get: (path: string, handler: Handler) => void handlers.set(`GET ${path}`, handler),
    post: (path: string, handler: Handler) => void handlers.set(`POST ${path}`, handler),
  } as unknown as Express;
  registerFileRoutes(app, deps);
  const handler = handlers.get('POST /api/files/write');
  assert.ok(handler, '文件写路由未注册');
  return (path, content) => {
    const result: CallResult = { status: 200, body: undefined };
    const res = {
      status(code: number) {
        result.status = code;
        return res;
      },
      json(body: unknown) {
        result.body = body;
        return res;
      },
    };
    handler({ query: {}, body: { path, content } }, res);
    return result;
  };
}

test('沙箱为项目父目录且禁用核心编辑时拒绝写 kernel/，源码不变', () => {
  const previousAllowCoreEdit = process.env.AGENT_ALLOW_CORE_EDIT;
  delete process.env.AGENT_ALLOW_CORE_EDIT;
  resetCoreEditGuard();
  const root = mkdtempSync(join(tmpdir(), 'mh-files-write-guard-'));
  try {
    const projectRoot = join(root, 'project');
    const protectedFile = join(projectRoot, 'kernel', 'guard.ts');
    mkdirSync(join(projectRoot, 'kernel'), { recursive: true });
    writeFileSync(protectedFile, 'original', 'utf8');

    const deps = {
      kernel: {
        rootDir: projectRoot,
        config: { get: (key: string, fallback: unknown) => (key === 'sandboxRoot' ? root : fallback) },
      },
      store: { getTenant: () => undefined },
    } as unknown as RouteDeps;
    const write = fileWriteHandler(deps);

    assert.equal(write('notes.txt', 'ordinary').status, 200, '沙箱内普通文件仍可写');
    assert.equal(readFileSync(join(root, 'notes.txt'), 'utf8'), 'ordinary');

    const denied = write('project/kernel/guard.ts', 'mutated');
    assert.equal(denied.status, 403);
    assert.equal(readFileSync(protectedFile, 'utf8'), 'original', '不得实际写入项目核心源码');
    assert.match((denied.body as { error: string }).error, /拒绝写入受保护路径/);
  } finally {
    if (previousAllowCoreEdit === undefined) delete process.env.AGENT_ALLOW_CORE_EDIT;
    else process.env.AGENT_ALLOW_CORE_EDIT = previousAllowCoreEdit;
    resetCoreEditGuard();
    rmSync(root, { recursive: true, force: true });
  }
});
