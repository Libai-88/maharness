import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Kernel } from '../../../kernel';
import { ToolExecutor } from '../../chat/tool-executor';
import type { ToolContext, ToolDef } from '../../../kernel/plugin-api';

type AcademicTool = ToolDef & { handler(args: unknown, ctx: ToolContext): Promise<unknown> };
function setup() {
  const root = mkdtempSync(join(tmpdir(), 'mh-academic-reference-lifecycle-'));
  const plugins = join(root, 'plugins');
  mkdirSync(plugins, { recursive: true });
  const kernel = new Kernel(root, {}, { userPluginsDir: plugins, corePluginsDir: join(root, 'empty-core'), dataDir: join(root, 'data') });
  const refsUrl = new URL('../references.ts', import.meta.url).href;
  return {
    root,
    kernel,
    add(id: string, fetcherExpression: string) {
      const dir = join(plugins, id);
      mkdirSync(dir, { recursive: true });
      writeFileSync(
        join(dir, 'plugin.json'),
        JSON.stringify({
          apiVersion: 2,
          id,
          name: id,
          version: '0.1.0',
          entry: 'index.ts',
          permissions: {
            capabilities: {
              tool: ['*'],
              service: ['*'],
              context: ['*'],
              provider: ['*'],
              persona: ['*'],
              listener: ['*'],
              command: ['*'],
              role: ['*'],
              api: ['*'],
            },
          },
        }),
      );
      writeFileSync(
        join(dir, 'index.ts'),
        `
        import { registerReferenceTools } from '${refsUrl}';
        export default { id: '${id}', name: '${id}', version: '0.1.0', onLoad(ctx) {
          registerReferenceTools(ctx, ${fetcherExpression});
        } };
      `,
      );
    },
    async cleanup() {
      try {
        await kernel.stop();
      } catch {
        /* continue fixture cleanup */
      }
      rmSync(root, { recursive: true, force: true });
    },
  };
}
const toolsFor = (kernel: Kernel) => kernel.plugins.capabilities('tool').map((cap) => cap.tool as AcademicTool);
const search = (kernel: Kernel, index = 0) => toolsFor(kernel).filter((tool) => tool.name === 'search_papers')[index];

test('real Kernel disable cancels only its registration and reload leaves old handlers stopped', async () => {
  const f = setup();
  try {
    f.add(
      'academic-a',
      `(_url, signal) => new Promise((_resolve, reject) => signal?.addEventListener('abort', () => reject(signal.reason), { once: true }))`,
    );
    f.add(
      'academic-b',
      `async (url) => ({ finalUrl: url, body: JSON.stringify({ message: { items: [{ DOI: '10.1234/b', title: ['Peer survives'] }] } }) })`,
    );
    await f.kernel.plugins.loadAll();
    const oldA = search(f.kernel, 0);
    const peer = search(f.kernel, 1);
    assert.ok(oldA && peer);
    const requestA = oldA.handler({ query: 'cancel A' }, { signal: new AbortController().signal } as never);
    await new Promise((resolve) => setTimeout(resolve, 20));
    const cancelled = assert.rejects(requestA);
    await f.kernel.plugins.disable('academic-a');
    await cancelled;
    const resultB = (await peer.handler({ query: 'keep B' }, { signal: new AbortController().signal } as never)) as {
      ok: boolean;
      data: { results: unknown[] };
    };
    assert.equal(resultB.ok, true);
    assert.equal(resultB.data.results.length, 1);
    await f.kernel.plugins.enable('academic-a');
    const freshA = search(f.kernel, 0);
    assert.ok(freshA);
    assert.notEqual(freshA, oldA);
    await assert.rejects(oldA.handler({ query: 'old registration' }, { signal: new AbortController().signal } as never));
    await f.kernel.plugins.disable('academic-a');
    await f.kernel.plugins.enable('academic-a');
    const newestA = search(f.kernel, 0);
    assert.ok(newestA);
    assert.notEqual(newestA, freshA);
  } finally {
    await f.cleanup();
  }
});

test('ToolExecutor retries failed read-only verification and maps receipts to original input', async () => {
  const f = setup();
  try {
    f.add(
      'academic-recovery',
      `(() => { let calls = 0; return async (url) => {
      calls += 1;
      if (calls === 1) throw Object.assign(new Error('HTTP 503'), { status: 503 });
      return { finalUrl: url, body: JSON.stringify({ DOI: '10.1234/good', title: ['Good'] }) };
    }; })()`,
    );
    await f.kernel.plugins.loadAll();
    const verify = toolsFor(f.kernel).find((tool) => tool.name === 'verify_reference');
    assert.ok(verify);
    assert.deepEqual(verify.outputSchema?.required, ['status', 'supplied', 'retrievedAt']);
    assert.equal(verify.sideEffect, 'read');
    const input = { doi: '10.1234/good', title: 'Good' };
    assert.equal(verify.idempotent, true);
    assert.deepEqual(verify.retry, { maxAttempts: 2 });
    const executor = new ToolExecutor({
      tool: verify,
      args: input,
      context: {
        turn: 0,
        sandboxRoot: f.root,
        signal: new AbortController().signal,
        trace: { startStep: () => ({ finish() {} }) },
      } as never,
      timeoutMs: 30000,
      policyApproved: true,
    });
    const recovered = (await executor.invoke(false)) as {
      ok: boolean;
      data: { status: string; supplied: unknown; record: { title?: string } };
    };
    assert.equal(recovered.ok, true, JSON.stringify(recovered));
    assert.equal(recovered.data.status, 'matched');
    assert.deepEqual(recovered.data.supplied, input);
    assert.equal(recovered.data.record.title, 'Good');
    const unavailableInput = { doi: '10.1234/not-found' };
    const unavailable = (await verify.handler(unavailableInput, { signal: new AbortController().signal } as never)) as {
      ok: boolean;
      data: { status: string; reasonCode: string; supplied: unknown };
    };
    assert.equal(unavailable.ok, true);
    assert.equal(unavailable.data.status, 'unverified');
    assert.equal(unavailable.data.reasonCode, 'doi_mismatch');
    assert.deepEqual(unavailable.data.supplied, unavailableInput);
  } finally {
    await f.cleanup();
  }
});

test('request aborted before handler processing is rejected without fetch', async () => {
  const f = setup();
  try {
    f.add('academic-preabort', `async () => { throw new Error('FETCHER_SHOULD_NOT_RUN'); }`);
    await f.kernel.plugins.loadAll();
    const tool = search(f.kernel);
    assert.ok(tool);
    const controller = new AbortController();
    controller.abort(new Error('already cancelled'));
    await assert.rejects(tool.handler({ query: 'must not fetch' }, { signal: controller.signal } as never), /already cancelled/);
  } finally {
    await f.cleanup();
  }
});

test('stopping one Kernel leaves another instance usable across repeated starts', async () => {
  const peer = setup();
  try {
    peer.add(
      'academic',
      `async (url) => ({ finalUrl: url, body: JSON.stringify({ message: { items: [{ DOI: '10.1234/peer', title: ['Peer instance'] }] } }) })`,
    );
    await peer.kernel.plugins.loadAll();
    const peerTool = search(peer.kernel);
    assert.ok(peerTool);
    for (let cycle = 0; cycle < 3; cycle++) {
      const instance = setup();
      try {
        instance.add(
          'academic',
          `(_url, signal) => new Promise((_resolve, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true }))`,
        );
        await instance.kernel.plugins.loadAll();
        const tool = search(instance.kernel);
        assert.ok(tool);
        const pending = tool.handler({ query: 'own instance' }, {} as ToolContext);
        const stopped = assert.rejects(pending);
        await instance.kernel.stop();
        await stopped;
        await assert.rejects(tool.handler({ query: 'closed instance' }, {} as ToolContext));
        const result = (await peerTool.handler({ query: 'peer' }, {} as ToolContext)) as {
          ok: boolean;
          data: { results: { title: string }[] };
        };
        assert.equal(result.ok, true);
        assert.equal(result.data.results[0]?.title, 'Peer instance');
      } finally {
        await instance.cleanup();
      }
    }
  } finally {
    await peer.cleanup();
  }
});

test('production reference tools honor Retry-After and stop fetching after disable during backoff', async () => {
  for (const name of ['search_papers', 'verify_reference']) {
    const f = setup();
    try {
      f.add(
        'academic-backoff',
        `(() => { let calls = 0; return async (url) => {
        calls += 1;
        if (calls === 1) throw Object.assign(new Error('HTTP 429'), { status: 429, retryAfter: '0.02' });
        throw new Error('FETCH_AFTER_DISABLE');
      }; })()`,
      );
      await f.kernel.plugins.loadAll();
      const tool = toolsFor(f.kernel).find((entry) => entry.name === name);
      assert.ok(tool);
      let disabled: Promise<unknown> | undefined;
      const delays: number[] = [];
      const result = await new ToolExecutor({
        tool,
        args: name === 'search_papers' ? { query: 'backoff' } : { doi: '10.1234/backoff' },
        context: {
          turn: 0,
          sandboxRoot: f.root,
          trace: {
            startStep: () => ({
              finish(event: { retryDelayMs: number }) {
                delays.push(event.retryDelayMs);
                disabled = f.kernel.plugins.disable('academic-backoff');
              },
            }),
          },
        } as never,
        timeoutMs: 30000,
        policyApproved: true,
      }).invoke(false);
      await disabled;
      assert.deepEqual(delays, [20], name);
      assert.equal(result.ok, false, name);
      assert.equal(result.failure?.code, 'TOOL_INTERRUPTED', name);
      assert.equal(result.failure?.retryable, false, name);
      assert.doesNotMatch(result.error ?? '', /FETCH_AFTER_DISABLE/, name);
    } finally {
      await f.cleanup();
    }
  }
});
