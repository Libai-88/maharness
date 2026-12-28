import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import type { Kernel } from '../../kernel';
import { handshakeLspServer } from '../../core/code-intel/lsp-admin';
import { registerLspServerRoutes } from '../routes/lsp-servers';

interface ServiceState {
  presets?: { id: string; label: string; command: string; args: string[]; extensions: string[]; installHint: string }[];
  handshake?: (cfg: unknown, root: string) => Promise<unknown>;
}

function setup(initial: Record<string, unknown> = {}, service?: ServiceState) {
  const values = new Map<string, unknown>(Object.entries(initial));
  const writes: [string, unknown][][] = [];
  const state = { revision: 'r1', batchResult: true, failureCode: undefined as string | undefined, service };
  const kernel = {
    rootDir: process.cwd(),
    config: {
      get: <T>(key: string, fallback?: T): T => (values.has(key) ? values.get(key) : fallback) as T,
      setPersistent: (key: string, value: unknown) => {
        values.set(key, value);
        writes.push([[key, value]]);
      },
      setPersistentBatch: (entries: readonly (readonly [string, unknown])[]) => {
        if (!state.batchResult) return false;
        writes.push(entries.map(([key, value]) => [key, value] as [string, unknown]));
        for (const [key, value] of entries) values.set(key, value);
        state.revision = `r${Number(state.revision.slice(1)) + 1}`;
        return true;
      },
      getPersistedRevision: () => state.revision,
      getPersistentFailureCode: () => state.failureCode,
    },
    plugins: { resolveService: (key: string) => (key === 'service:lsp-admin' ? state.service : undefined) },
  } as unknown as Kernel;
  const handlers = new Map<string, (req: unknown, res: unknown) => unknown>();
  const app = {
    get: (path: string, handler: (req: unknown, res: unknown) => unknown) => (handlers.set(`GET ${path}`, handler), app),
    put: (path: string, handler: (req: unknown, res: unknown) => unknown) => (handlers.set(`PUT ${path}`, handler), app),
    post: (path: string, handler: (req: unknown, res: unknown) => unknown) => (handlers.set(`POST ${path}`, handler), app),
    delete: (path: string, handler: (req: unknown, res: unknown) => unknown) => (handlers.set(`DELETE ${path}`, handler), app),
  };
  registerLspServerRoutes(app as never, { kernel } as never);
  return { values, writes, state, handlers };
}

async function invoke(
  handlers: Map<string, (req: unknown, res: unknown) => unknown>,
  key: string,
  input: { body?: unknown; params?: Record<string, string>; query?: Record<string, string> } = {},
) {
  let status = 200;
  let result: unknown;
  const res = {
    status: (code: number) => {
      status = code;
      return res;
    },
    json: (value: unknown) => {
      result = value;
      return res;
    },
  };
  await handlers.get(key)!({ body: input.body, params: input.params ?? {}, query: input.query ?? {} }, res);
  return { status, result };
}

const tsServer = { name: 'ts', command: 'typescript-language-server', args: ['--stdio'], extensions: ['.ts', '.tsx'] };

describe('LSP 服务器配置 API', () => {
  test('GET 空配置 / PUT 校验并持久化 / 乐观锁冲突 / DELETE', async () => {
    const { handlers, values, state } = setup();
    const empty = await invoke(handlers, 'GET /api/lsp/servers');
    assert.equal(empty.status, 200);
    assert.deepEqual(empty.result, { revision: 'r1', servers: [], count: 0, errors: [] });

    const saved = await invoke(handlers, 'PUT /api/lsp/servers', { body: { revision: 'r1', servers: [tsServer] } });
    assert.equal(saved.status, 200);
    assert.deepEqual(saved.result, { ok: true, revision: 'r2' });
    assert.deepEqual(values.get('codeIntel.lsp'), {
      ts: { command: 'typescript-language-server', args: ['--stdio'], extensions: ['.ts', '.tsx'] },
    });

    const listed = await invoke(handlers, 'GET /api/lsp/servers');
    assert.equal((listed.result as { count: number }).count, 1);
    assert.deepEqual((listed.result as { servers: unknown[] }).servers, [tsServer]);

    const stale = await invoke(handlers, 'PUT /api/lsp/servers', { body: { revision: 'r1', servers: [] } });
    assert.equal(stale.status, 409);

    const badExt = await invoke(handlers, 'PUT /api/lsp/servers', { body: { servers: [{ ...tsServer, extensions: ['ts'] }] } });
    assert.equal(badExt.status, 400);
    const dup = await invoke(handlers, 'PUT /api/lsp/servers', { body: { servers: [tsServer, tsServer] } });
    assert.equal(dup.status, 400);
    const badName = await invoke(handlers, 'PUT /api/lsp/servers', { body: { servers: [{ ...tsServer, name: '../evil' }] } });
    assert.equal(badName.status, 400);
    const newlineCmd = await invoke(handlers, 'PUT /api/lsp/servers', { body: { servers: [{ ...tsServer, command: 'a\nb' }] } });
    assert.equal(newlineCmd.status, 400);

    state.batchResult = false;
    const failed = await invoke(handlers, 'PUT /api/lsp/servers', { body: { servers: [tsServer] } });
    assert.equal(failed.status, 503);
    state.batchResult = true;

    const missing = await invoke(handlers, 'DELETE /api/lsp/servers/:name', { params: { name: 'nope' } });
    assert.equal(missing.status, 404);
    const removed = await invoke(handlers, 'DELETE /api/lsp/servers/:name', { params: { name: 'ts' }, query: { revision: 'r2' } });
    assert.equal(removed.status, 200);
    assert.deepEqual(removed.result, { ok: true, removed: 'ts', revision: 'r3' });
    const after = await invoke(handlers, 'GET /api/lsp/servers');
    assert.equal((after.result as { count: number }).count, 0);
  });

  test('GET presets 与 POST /api/lsp/servers/test 握手编排', async () => {
    const calls: Array<{ cfg: unknown; root: string }> = [];
    const { handlers } = setup(
      { 'codeIntel.lsp': { ts: { command: 'node', args: ['server.js'], extensions: ['.ts'] } } },
      {
        presets: [
          {
            id: 'typescript',
            label: 'TS',
            command: 'typescript-language-server',
            args: ['--stdio'],
            extensions: ['.ts'],
            installHint: 'npm i -g',
          },
        ],
        handshake: async (cfg, root) => {
          calls.push({ cfg, root });
          return {
            ok: true,
            checkedAt: 123,
            durationMs: 45,
            capabilities: ['hoverProvider'],
            serverInfo: { name: 'mock', version: '1.0' },
          };
        },
      },
    );
    const presets = await invoke(handlers, 'GET /api/lsp/presets');
    assert.equal((presets.result as { presets: unknown[] }).presets.length, 1);

    const byName = await invoke(handlers, 'POST /api/lsp/servers/test', { body: { name: 'ts' } });
    assert.equal(byName.status, 200);
    assert.equal(calls.length, 1);
    assert.deepEqual(calls[0]?.cfg, { command: 'node', args: ['server.js'], extensions: ['.ts'] });
    const report = byName.result as { ok: boolean; name: string; command: string; capabilities: string[]; resolvedPath?: string };
    assert.equal(report.ok, true);
    assert.equal(report.name, 'ts');
    assert.equal(report.command, 'node');
    assert.deepEqual(report.capabilities, ['hoverProvider']);
    assert.ok(report.resolvedPath);

    const inline = await invoke(handlers, 'POST /api/lsp/servers/test', {
      body: { name: 'inline', server: { command: 'node', extensions: ['.ts'] } },
    });
    assert.equal(inline.status, 200);
    assert.equal(calls.length, 2);

    const invalid = await invoke(handlers, 'POST /api/lsp/servers/test', { body: {} });
    assert.equal(invalid.status, 400);
    const unknown = await invoke(handlers, 'POST /api/lsp/servers/test', { body: { name: 'ghost' } });
    assert.equal(unknown.status, 400);

    const noService = setup();
    const degraded = await invoke(noService.handlers, 'POST /api/lsp/servers/test', { body: { server: tsServer } });
    assert.equal(degraded.status, 503);
    assert.match(String((degraded.result as { error: string }).error), /未加载/);
  });

  test('handshakeLspServer 真实握手返回 serverInfo/capabilities，缺失命令返回 ok=false', async (t) => {
    const root = mkdtempSync(join(tmpdir(), 'mh-lsp-handshake-'));
    t.after(() => rmSync(root, { recursive: true, force: true }));
    const script = join(root, 'mock-lsp.mjs');
    writeFileSync(
      script,
      `let b=Buffer.alloc(0);function s(o){const x=Buffer.from(JSON.stringify(o));process.stdout.write('Content-Length: '+x.length+'\\r\\n\\r\\n'+x.toString());}
process.stdin.on('data',(c)=>{b=Buffer.concat([b,c]);for(;;){const a=b.indexOf('\\r\\n\\r\\n');if(a<0)return;const m=/Content-Length:\\s*(\\d+)/i.exec(b.slice(0,a).toString());if(!m)return;const n=+m[1];if(b.length<a+4+n)return;const msg=JSON.parse(b.slice(a+4,a+4+n).toString());b=b.slice(a+4+n);if(msg.method==='initialize')s({jsonrpc:'2.0',id:msg.id,result:{capabilities:{hoverProvider:true,renameProvider:true},serverInfo:{name:'mock-lsp',version:'0.1'}}});else if(msg.method==='shutdown')s({jsonrpc:'2.0',id:msg.id,result:null});else if(msg.method==='exit')process.exit(0);}});`,
    );
    const report = await handshakeLspServer({ command: process.execPath, args: [script], extensions: ['.ts'] }, root);
    assert.equal(report.ok, true, report.error);
    assert.deepEqual(report.serverInfo, { name: 'mock-lsp', version: '0.1' });
    assert.deepEqual(report.capabilities.sort(), ['hoverProvider', 'renameProvider']);

    const broken = await handshakeLspServer({ command: 'mh-lsp-command-that-does-not-exist-xyz', args: [], extensions: ['.ts'] }, root);
    assert.equal(broken.ok, false);
    assert.ok((broken.error ?? '').length > 0);
  });
});
