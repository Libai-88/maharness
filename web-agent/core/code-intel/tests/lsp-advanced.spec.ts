import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import codeIntelPlugin from '../index';

const MOCK_LSP = `
let buf = Buffer.alloc(0);
let rootUri = '';
function send(obj) {
  const body = Buffer.from(JSON.stringify(obj));
  process.stdout.write('Content-Length: ' + body.length + '\\r\\n\\r\\n');
  process.stdout.write(body);
}
function range(sl, sc, el, ec) { return { start: { line: sl, character: sc }, end: { line: el, character: ec } }; }
process.stdin.on('data', (chunk) => {
  buf = Buffer.concat([buf, chunk]);
  for (;;) {
    const at = buf.indexOf('\\r\\n\\r\\n');
    if (at < 0) return;
    const head = buf.slice(0, at).toString('ascii');
    const m = /Content-Length:\\s*(\\d+)/i.exec(head);
    if (!m) { buf = buf.slice(at + 4); continue; }
    const len = Number(m[1]);
    if (buf.length < at + 4 + len) return;
    const msg = JSON.parse(buf.slice(at + 4, at + 4 + len).toString('utf8'));
    buf = buf.slice(at + 4 + len);
    if (msg.method === 'initialize') {
      rootUri = msg.params.rootUri;
      send({ jsonrpc: '2.0', id: msg.id, result: { capabilities: {} } });
    } else if (msg.method === 'workspace/symbol') {
      send({ jsonrpc: '2.0', id: msg.id, result: [
        { name: 'fooThing', kind: 12, containerName: 'mod', location: { uri: rootUri + '/a.ts', range: range(0, 16, 0, 19) } },
        { name: 'outside', kind: 5, location: { uri: 'file:///etc/passwd', range: range(0, 0, 0, 1) } }
      ] });
    } else if (msg.method === 'textDocument/codeAction') {
      send({ jsonrpc: '2.0', id: msg.id, result: [
        { title: 'Fix it', kind: 'quickfix', isPreferred: true, edit: { changes: {} } },
        { title: 'Run cmd', command: { title: 't', command: 'x' } },
        { title: 'Disabled one', disabled: { reason: 'nope' } }
      ] });
    } else if (msg.method === 'textDocument/prepareRename') {
      if (msg.params.position.character === 99) { send({ jsonrpc: '2.0', id: msg.id, result: null }); return; }
      send({ jsonrpc: '2.0', id: msg.id, result: { range: range(0, 16, 0, 19), placeholder: 'foo' } });
    } else if (msg.method === 'textDocument/rename') {
      send({ jsonrpc: '2.0', id: msg.id, result: { changes: {
        [rootUri + '/a.ts']: [{ range: range(0, 16, 0, 19), newText: msg.params.newName }],
        [rootUri + '/b.ts']: [{ range: range(1, 10, 1, 13), newText: msg.params.newName }],
        'file:///etc/passwd': [{ range: range(0, 0, 0, 1), newText: 'x' }]
      } } });
    } else if (msg.method === 'textDocument/prepareCallHierarchy') {
      send({ jsonrpc: '2.0', id: msg.id, result: [{ name: 'main', kind: 12, uri: msg.params.textDocument.uri, range: range(0, 0, 2, 1), selectionRange: range(0, 16, 0, 19) }] });
    } else if (msg.method === 'callHierarchy/incomingCalls') {
      send({ jsonrpc: '2.0', id: msg.id, result: [{ from: { name: 'caller', kind: 12, detail: 'b.ts', uri: rootUri + '/b.ts', selectionRange: range(1, 0, 1, 3) }, fromRanges: [range(1, 4, 1, 7)] }] });
    } else if (msg.method === 'callHierarchy/outgoingCalls') {
      send({ jsonrpc: '2.0', id: msg.id, result: [{ to: { name: 'callee', kind: 12, uri: rootUri + '/a.ts', selectionRange: range(2, 0, 2, 3) }, fromRanges: [range(1, 8, 1, 12)] }] });
    } else if (msg.method === 'shutdown') {
      send({ jsonrpc: '2.0', id: msg.id, result: null });
    } else if (msg.method === 'exit') {
      process.exit(0);
    }
  }
});
`;

describe('LSP 高级操作工具', () => {
  test('workspace symbols / code actions / call hierarchy / rename dry-run 与 apply', async () => {
    const root = mkdtempSync(join(tmpdir(), 'mh-lsp-adv-'));
    const script = join(root, 'mock-lsp.mjs');
    writeFileSync(join(root, 'a.ts'), 'export function foo() {\n  return 1;\n}\n');
    writeFileSync(join(root, 'b.ts'), 'import { foo } from "./a";\nconst y = foo();\n');
    writeFileSync(script, MOCK_LSP);
    const tools = new Map<string, any>();
    let stopServers: (() => void) | undefined;
    codeIntelPlugin.onLoad({
      config: {
        get: <T>(key: string, fallback?: T): T =>
          (key === 'codeIntel.lsp' ? ({ mock: { command: process.execPath, args: [script], extensions: ['.ts'] } } as T) : fallback) as T,
      },
      paths: { data: root },
      register(value: any) {
        if (value.kind === 'tool') tools.set(value.tool.name, value.tool);
      },
      effect(_init: () => void, cleanupFn: () => () => void) {
        stopServers = cleanupFn();
      },
      logger: { info() {} },
    } as never);
    const tctx = { sessionId: 'lsp-adv', turn: 0, sandboxRoot: root, unrestricted: true, cache: {}, trace: {} };

    const found = await tools.get('lsp_workspace_symbols').handler({ query: 'foo', path: 'a.ts' }, tctx);
    assert.equal(found.ok, true, found.error);
    assert.equal(found.data.count, 1);
    assert.deepEqual(found.data.symbols[0], { name: 'fooThing', kind: 'Function', container: 'mod', file: 'a.ts', line: 1, character: 17 });

    const actions = await tools.get('lsp_code_actions').handler({ path: 'a.ts', line: 1, character: 17 }, tctx);
    assert.equal(actions.ok, true, actions.error);
    assert.equal(actions.data.count, 3);
    assert.deepEqual(actions.data.actions[0], {
      title: 'Fix it',
      kind: 'quickfix',
      preferred: true,
      hasEdit: true,
      hasCommand: false,
      disabled: false,
    });
    assert.equal(actions.data.actions[1].hasCommand, true);
    assert.equal(actions.data.actions[2].disabled, true);

    const incoming = await tools.get('lsp_call_hierarchy').handler({ path: 'a.ts', line: 1, character: 17, direction: 'incoming' }, tctx);
    assert.equal(incoming.ok, true, incoming.error);
    assert.equal(incoming.data.root.name, 'main');
    assert.equal(incoming.data.root.character, 17);
    assert.equal(incoming.data.count, 1);
    assert.equal(incoming.data.calls[0].name, 'caller');
    assert.deepEqual(incoming.data.calls[0].callSites, [{ line: 2, character: 5 }]);
    const outgoing = await tools.get('lsp_call_hierarchy').handler({ path: 'a.ts', line: 1, character: 17, direction: 'outgoing' }, tctx);
    assert.equal(outgoing.ok, true, outgoing.error);
    assert.equal(outgoing.data.calls[0].name, 'callee');

    const renameTool = tools.get('lsp_rename');
    assert.equal(renameTool.assessApproval({ apply: false }).needsApproval, false);
    assert.equal(renameTool.assessApproval({ apply: true }).needsApproval, true);
    const dry = await renameTool.handler({ path: 'a.ts', line: 1, character: 17, newName: 'bar' }, tctx);
    assert.equal(dry.ok, true, dry.error);
    assert.equal(dry.data.applied, false);
    assert.equal(dry.data.fileCount, 2);
    assert.equal(dry.data.totalEdits, 2);
    assert.equal(dry.data.skipped, 1);
    assert.deepEqual(dry.data.files.map((f: { file: string }) => f.file).sort(), ['a.ts', 'b.ts']);
    assert.match(readFileSync(join(root, 'a.ts'), 'utf8'), /function foo/);

    const applied = await renameTool.handler({ path: 'a.ts', line: 1, character: 17, newName: 'bar', apply: true }, tctx);
    assert.equal(applied.ok, true, applied.error);
    assert.equal(applied.data.applied, true);
    assert.match(readFileSync(join(root, 'a.ts'), 'utf8'), /function bar/);
    assert.match(readFileSync(join(root, 'b.ts'), 'utf8'), /const y = bar\(\)/);
    assert.match(readFileSync(join(root, 'b.ts'), 'utf8'), /import \{ foo \}/);

    const unsupported = await renameTool.handler({ path: 'a.ts', line: 1, character: 100, newName: 'baz' }, tctx);
    assert.equal(unsupported.ok, false, JSON.stringify(unsupported));
    assert.match(unsupported.error, /不支持重命名/);
    const unchanged = await tools.get('lsp_rename').handler({ path: 'a.ts', line: 1, character: 17 }, tctx);
    assert.equal(unchanged.ok, false);

    stopServers?.();
    await new Promise((resolve) => setTimeout(resolve, 500));
    rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });
});
