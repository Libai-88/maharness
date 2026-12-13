import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import plugin from '../index';
import type { Capability, PluginContext, ToolContext, ToolDef } from '../../../kernel/types';
import type { ViewPayload } from '../../../contracts/ui';

test('search engines and directory tools enforce the same private-data boundary as read_file', async () => {
  const root = mkdtempSync(join(tmpdir(), 'mh-search-boundary-'));
  const tools = new Map<string, ToolDef>();
  const trace = { startStep: () => ({ finish() {} }) };
  const cache = { makeKey: () => '', l2Get: () => ({ hit: false }), l2Set() {} };
  const context = { sandboxRoot: root, turn: 0, cache, trace } as unknown as ToolContext;
  const ctx = {
    paths: { root },
    config: { get: (_key: string, fallback: unknown) => fallback },
    register: (cap: Capability) => {
      if (cap.kind === 'tool') tools.set(cap.tool.name, cap.tool);
    },
    logger: { info() {} },
  } as unknown as PluginContext;
  try {
    mkdirSync(join(root, 'data'));
    mkdirSync(join(root, 'nested'));
    writeFileSync(join(root, 'data', 'private.txt'), 'boundary-marker PRIVATE');
    writeFileSync(join(root, 'nested', '.env'), 'boundary-marker PRIVATE');
    writeFileSync(join(root, 'public.txt'), 'boundary-marker PUBLIC');
    await plugin.onLoad(ctx);
    for (const contextLines of [0, 1]) {
      const result = await tools.get('grep')!.handler({ pattern: 'boundary-marker', contextLines }, context);
      assert.equal(result.ok, true);
      assert.match(JSON.stringify(result.data), /PUBLIC/);
      assert.doesNotMatch(JSON.stringify(result.data), /PRIVATE/);
      assert.equal((await tools.get('grep')!.handler({ pattern: '.', path: 'data', contextLines }, context)).ok, false);
    }
    const glob = await tools.get('glob')!.handler({ pattern: '**/*' }, context);
    assert.doesNotMatch(JSON.stringify(glob.data), /private\.txt|\.env/);
    for (const name of ['list_dir', 'glob']) {
      assert.equal((await tools.get(name)!.handler({ path: 'data', pattern: '**/*' }, context)).ok, false);
    }
    const listing = await tools.get('list_dir')!.handler({ path: 'nested' }, context);
    assert.doesNotMatch(JSON.stringify(listing.data), /\.env/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('config.json and project rule writes require approval without a blocking read ban', async () => {
  const root = mkdtempSync(join(tmpdir(), 'mh-write-boundary-'));
  const tools = new Map<string, ToolDef>();
  const context = { sandboxRoot: root, turn: 0 } as unknown as ToolContext;
  const ctx = {
    paths: { root },
    config: { get: (_key: string, fallback: unknown) => fallback },
    register: (cap: Capability) => {
      if (cap.kind === 'tool') tools.set(cap.tool.name, cap.tool);
    },
    logger: { info() {} },
  } as unknown as PluginContext;
  try {
    await plugin.onLoad(ctx);
    const write = tools.get('write_file')!;
    for (const path of ['config.json', 'AGENTS.md', '.maharness/rules/team.md']) {
      const verdict = write.assessApproval!({ path, content: 'x', expectedVersion: null }, context);
      assert.equal(verdict.needsApproval, true, path);
      assert.match(verdict.reason, /敏感|规则|config/, path);
      const result = await write.handler({ path, content: 'x', expectedVersion: null }, context);
      assert.equal(result.ok, false, path);
      assert.equal(result.needsApproval, true, path);
    }
    assert.equal(write.assessApproval!({ path: 'notes.md', content: 'x', expectedVersion: null }, context).needsApproval, false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('read_file review mode returns a bounded file review view', async () => {
  const root = mkdtempSync(join(tmpdir(), 'mh-file-review-'));
  const tools = new Map<string, ToolDef>();
  const cached = new Map<string, unknown>();
  let hits = 0;
  const context = {
    sandboxRoot: root,
    turn: 0,
    cache: {
      makeKey: (parts: string[]) => parts.join('|'),
      l2Get: (key: string) => {
        if (cached.has(key)) hits++;
        return { hit: cached.has(key), value: cached.get(key) };
      },
      l2Set: (key: string, value: unknown) => cached.set(key, value),
    },
    trace: { startStep: () => ({ finish() {} }) },
  } as unknown as ToolContext;
  const ctx = {
    paths: { root },
    config: { get: (_key: string, fallback: unknown) => fallback },
    register: (cap: Capability) => {
      if (cap.kind === 'tool') tools.set(cap.tool.name, cap.tool);
    },
    logger: { info() {} },
  } as unknown as PluginContext;
  try {
    writeFileSync(join(root, 'review.md'), '第一行\n第二行\n');
    await plugin.onLoad(ctx);
    const read = tools.get('read_file');
    assert.ok(read);
    const plain = await read.handler({ path: 'review.md' }, context);
    assert.equal(plain.view, undefined);
    const reviewed = await read.handler({ path: 'review.md', review: true }, context);
    assert.equal(reviewed.ok, true);
    assert.equal((reviewed.view as { v: number }).v, 1);
    assert.match(JSON.stringify(reviewed.view), /review\.md/);
    assert.match(JSON.stringify(reviewed.view), /第一行/);
    assert.equal(hits, 1);
    assert.deepEqual(reviewed.data, plain.data);
    assert.equal((await read.handler({ path: 'review.md' }, context)).view, undefined);

    writeFileSync(join(root, 'long.txt'), `开头\n${'长'.repeat(5000)}\n结尾`);
    const long = await read.handler({ path: 'long.txt', offset: 2, limit: 1, lineNumbers: true, review: true }, context);
    const view = long.view as ViewPayload;
    assert.equal(view.spec.elements.preview?.props?.content, `2: ${'长'.repeat(3997)}`);
    assert.equal(view.spec.elements.summary?.props?.content, '第 2–2 行，共 3 行');
    assert.equal(view.meta.truncated, true);
    assert.match(String(view.spec.elements.note?.props?.body), /预览已截断/);
    const tail = await read.handler({ path: 'long.txt', offset: 3, review: true }, context);
    assert.equal((tail.view as ViewPayload).spec.elements.preview?.props?.content, '结尾');
    assert.equal((tail.view as ViewPayload).meta.truncated, undefined);
    writeFileSync(join(root, '.env'), 'private');
    assert.equal((await read.handler({ path: '.env', review: true }, context)).view, undefined);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('contract writes stay on the named file and recheck junctions at execution time', async () => {
  const root = mkdtempSync(join(tmpdir(), 'mh-contract-boundary-'));
  const tools = new Map<string, ToolDef>();
  const context = {
    sandboxRoot: root,
    turn: 0,
    runId: 'child',
    tenantId: 'tenant-a',
    cache: { l2DeleteNamespace() {} },
    authorization: { workspace: root, profile: 'standard', revision: 0, readOnly: false, artifactWritePaths: ['delivery/result.md'] },
  } as unknown as ToolContext;
  const ctx = {
    paths: { root },
    config: { get: (_key: string, fallback: unknown) => fallback },
    register: (cap: Capability) => {
      if (cap.kind === 'tool') tools.set(cap.tool.name, cap.tool);
    },
    logger: { info() {} },
  } as unknown as PluginContext;
  try {
    await plugin.onLoad(ctx);
    const write = (path: string) => tools.get('write_file')!.handler({ path, content: 'approved result', expectedVersion: null }, context);
    for (const path of ['other.md', '../escape.md', 'delivery/../other.md', 'delivery/result.md:stream', 'delivery/result.md.']) {
      assert.equal((await write(path)).ok, false, path);
    }
    assert.equal(existsSync(join(root, 'other.md')), false);
    const written = await write('delivery/result.md');
    assert.equal(written.ok, true);
    const expectedVersion = (written.data as { version: string }).version;
    const edited = await tools
      .get('edit_file')!
      .handler({ path: 'delivery/result.md', edits: [{ oldText: 'approved', newText: 'reviewed' }], expectedVersion }, context);
    assert.equal(edited.ok, true);
    assert.equal(readFileSync(join(root, 'delivery/result.md'), 'utf8'), 'reviewed result');
    context.authorization!.readOnly = true;
    assert.equal((await write('delivery/result.md')).ok, false);
    context.authorization!.readOnly = false;
    rmSync(join(root, 'delivery'), { recursive: true });
    mkdirSync(join(root, 'other-tenant'));
    symlinkSync(join(root, 'other-tenant'), join(root, 'delivery'), process.platform === 'win32' ? 'junction' : 'dir');
    assert.equal((await write('delivery/result.md')).ok, false);
    assert.equal(existsSync(join(root, 'other-tenant/result.md')), false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
