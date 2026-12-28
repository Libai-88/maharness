import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:http';
import { existsSync, mkdtempSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import browserPlugin from '../index';
import { discoverBrowserExecutable } from '../page';
import { discoverPlaywrightFfmpeg } from '../video-ffmpeg';

const CHROME = process.env.MAHARNESS_TEST_BROWSER ?? discoverBrowserExecutable() ?? '';
const HAS_FFMPEG = !!discoverPlaywrightFfmpeg();

async function startOrigin(): Promise<{ server: Server; base: string }> {
  const server = createServer((_req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/html' });
    res.end('<html><body><h1 id="home">Home</h1></body></html>');
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  const port = typeof address === 'object' && address ? address.port : 0;
  return { server, base: `http://127.0.0.1:${port}` };
}

function loadBrowser(dataDir: string, extra: Array<[string, unknown]> = []) {
  const tools = new Map<string, any>();
  let cleanup: (() => void) | undefined;
  const config = new Map<string, unknown>([
    ['browser.enabled', true],
    ['browser.executablePath', CHROME],
    ['browser.allowPrivate', true],
    ['browser.headless', true],
    ['browser.persistent', false],
    ...extra,
  ]);
  browserPlugin.onLoad({
    config: { get: <T>(key: string, fallback?: T): T => (config.has(key) ? (config.get(key) as T) : (fallback as T)) },
    paths: { data: dataDir },
    register(value: any) {
      if (value.kind === 'tool') tools.set(value.tool.name, value.tool);
    },
    effect(_init: () => void, cleanupFn: () => () => void) {
      cleanup = cleanupFn();
    },
    logger: { info() {} },
  } as never);
  return { tools, cleanup: () => cleanup?.() };
}

describe('浏览器证据工具：network mock / trace / video', {
  skip: CHROME ? false : '本机未发现 Chromium/Chrome/Edge，跳过真实浏览器证据测试',
}, () => {
  it('browser_network_mock 拦截命中规则并统计 hits，remove/clear 生效', async () => {
    const { server, base } = await startOrigin();
    const dataDir = mkdtempSync(join(tmpdir(), 'mh-browser-mock-'));
    const { tools, cleanup } = loadBrowser(dataDir);
    const ctx = { sessionId: 'evidence-mock', turn: 0, sandboxRoot: dataDir, cache: {}, trace: {} };
    try {
      assert.equal((await tools.get('browser_open').handler({ url: `${base}/` }, ctx)).ok, true);
      const empty = await tools.get('browser_network_mock').handler({ action: 'list' }, ctx);
      assert.equal(empty.data.count, 0);
      const added = await tools.get('browser_network_mock').handler(
        {
          action: 'add',
          urlPattern: '**/api/users*',
          method: 'GET',
          status: 503,
          contentType: 'application/json',
          body: '{"error":"down"}',
        },
        ctx,
      );
      assert.equal(added.ok, true, added.error);
      assert.equal(added.data.rule.id, 'mock-1');
      const nav = await tools.get('browser_open').handler({ url: `${base}/api/users?page=2` }, ctx);
      assert.equal(nav.ok, true, nav.error);
      const body = await tools.get('browser_evaluate').handler({ script: 'document.body.innerText' }, ctx);
      assert.match(String(body.data.result), /down/);
      const listed = await tools.get('browser_network_mock').handler({ action: 'list' }, ctx);
      assert.equal(listed.data.hits >= 1, true);
      assert.equal(listed.data.rules[0].status, 503);
      const wrongMethod = await tools
        .get('browser_network_mock')
        .handler({ action: 'add', urlPattern: '**/api/users*', method: 'POST', status: 201, body: 'created' }, ctx);
      assert.equal(wrongMethod.data.rule.id, 'mock-2');
      const removed = await tools.get('browser_network_mock').handler({ action: 'remove', id: 'mock-1' }, ctx);
      assert.equal(removed.data.removed, 1);
      const cleared = await tools.get('browser_network_mock').handler({ action: 'clear' }, ctx);
      assert.equal(cleared.data.cleared, 1);
      const bad = await tools.get('browser_network_mock').handler({ action: 'add', urlPattern: '' }, ctx);
      assert.equal(bad.ok, false);
      await tools.get('browser_close').handler({}, ctx);
    } finally {
      cleanup();
      rmSync(dataDir, { recursive: true, force: true });
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it('browser_trace 录制落盘为 zip 且大小非零；重复 start 被拒', async () => {
    const { server, base } = await startOrigin();
    const dataDir = mkdtempSync(join(tmpdir(), 'mh-browser-trace-'));
    const { tools, cleanup } = loadBrowser(dataDir);
    const ctx = { sessionId: 'evidence-trace', turn: 0, sandboxRoot: dataDir, cache: {}, trace: {} };
    try {
      assert.equal((await tools.get('browser_open').handler({ url: `${base}/` }, ctx)).ok, true);
      const start = await tools.get('browser_trace').handler({ action: 'start' }, ctx);
      assert.equal(start.ok, true, start.error);
      assert.equal(start.data.active, true);
      const twice = await tools.get('browser_trace').handler({ action: 'start' }, ctx);
      assert.equal(twice.ok, false);
      const mock = await tools.get('browser_network_mock').handler(
        {
          action: 'add',
          urlPattern: '**/traced*',
          contentType: 'text/html',
          body: '<html><body><h1 id="t">Traced Page</h1></body></html>',
        },
        ctx,
      );
      assert.equal(mock.ok, true, mock.error);
      const nav = await tools.get('browser_open').handler({ url: `${base}/traced` }, ctx);
      assert.equal(nav.ok, true, nav.error);
      const stop = await tools.get('browser_trace').handler({ action: 'stop' }, ctx);
      assert.equal(stop.ok, true, stop.error);
      assert.equal(stop.data.active, false);
      assert.ok(stop.data.sizeBytes > 0);
      const saved = join(dataDir, stop.data.path);
      assert.equal(existsSync(saved), true);
      assert.equal(statSync(saved).size, stop.data.sizeBytes);
      const statusAfter = await tools.get('browser_trace').handler({ action: 'status' }, ctx);
      assert.equal(statusAfter.data.active, false);
      const notActive = await tools.get('browser_trace').handler({ action: 'stop' }, ctx);
      assert.equal(notActive.ok, false);
      await tools.get('browser_close').handler({}, ctx);
    } finally {
      cleanup();
      rmSync(dataDir, { recursive: true, force: true });
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it('未安装 Playwright ffmpeg 时开启录制给出明确错误而不挂起', async () => {
    const { server, base } = await startOrigin();
    const root = mkdtempSync(join(tmpdir(), 'mh-browser-noffmpeg-'));
    const prev = process.env.PLAYWRIGHT_BROWSERS_PATH;
    process.env.PLAYWRIGHT_BROWSERS_PATH = root;
    const { tools, cleanup } = loadBrowser(root, [['browser.recordVideo', true]]);
    const ctx = { sessionId: 'evidence-noffmpeg', turn: 0, sandboxRoot: root, cache: {}, trace: {} };
    try {
      const opened = await tools.get('browser_open').handler({ url: `${base}/` }, ctx);
      assert.equal(opened.ok, false);
      assert.match(String(opened.error), /ffmpeg/);
    } finally {
      if (prev === undefined) delete process.env.PLAYWRIGHT_BROWSERS_PATH;
      else process.env.PLAYWRIGHT_BROWSERS_PATH = prev;
      cleanup();
      rmSync(root, { recursive: true, force: true });
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it('browser_video 保存 webm 证据并重开空白页，未开启录制时明确报错', {
    skip: HAS_FFMPEG ? false : '未安装 Playwright ffmpeg，跳过视频录制端到端',
  }, async () => {
    const { server, base } = await startOrigin();
    const dataDir = mkdtempSync(join(tmpdir(), 'mh-browser-video-'));
    const noRecordDir = mkdtempSync(join(tmpdir(), 'mh-browser-novideo-'));
    const noRecord = loadBrowser(noRecordDir);
    const ctxOff = { sessionId: 'evidence-video-off', turn: 0, sandboxRoot: noRecordDir, cache: {}, trace: {} };
    try {
      assert.equal((await noRecord.tools.get('browser_open').handler({ url: `${base}/` }, ctxOff)).ok, true);
      const refused = await noRecord.tools.get('browser_video').handler({ action: 'save' }, ctxOff);
      assert.equal(refused.ok, false);
      assert.match(refused.error, /recordVideo/);
      await noRecord.tools.get('browser_close').handler({}, ctxOff);
    } finally {
      noRecord.cleanup();
      rmSync(noRecordDir, { recursive: true, force: true });
    }
    const { tools, cleanup } = loadBrowser(dataDir, [['browser.recordVideo', true]]);
    const ctx = { sessionId: 'evidence-video', turn: 0, sandboxRoot: dataDir, cache: {}, trace: {} };
    try {
      assert.equal((await tools.get('browser_open').handler({ url: `${base}/` }, ctx)).ok, true);
      const status = await tools.get('browser_video').handler({ action: 'status' }, ctx);
      assert.equal(status.ok, true, status.error);
      assert.equal(status.data.recording, true);
      const mock = await tools
        .get('browser_network_mock')
        .handler(
          { action: 'add', urlPattern: '**/clip*', contentType: 'text/html', body: '<html><body><h1 id="v">Video Page</h1></body></html>' },
          ctx,
        );
      assert.equal(mock.ok, true, mock.error);
      const nav = await tools.get('browser_open').handler({ url: `${base}/clip` }, ctx);
      assert.equal(nav.ok, true, nav.error);
      const saved = await tools.get('browser_video').handler({ action: 'save' }, ctx);
      assert.equal(saved.ok, true, saved.error);
      assert.equal(saved.data.reopenedPage, true);
      assert.ok(saved.data.sizeBytes > 0);
      const file = join(dataDir, saved.data.path);
      assert.equal(existsSync(file), true);
      assert.match(saved.data.path, /\.webm$/);
      const snap = await tools.get('browser_snapshot').handler({}, ctx);
      assert.equal(snap.ok, true, snap.error);
      await tools.get('browser_close').handler({}, ctx);
    } finally {
      cleanup();
      rmSync(dataDir, { recursive: true, force: true });
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});
