import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import browserPlugin from '../index';
import { discoverBrowserExecutable } from '../page';

type Tool = { handler: (args: Record<string, unknown>, ctx: unknown) => Promise<Record<string, any>> };

const CHROME = process.env.MAHARNESS_TEST_BROWSER ?? discoverBrowserExecutable() ?? '';

function extractRefFor(snapshot: string, textPattern: RegExp): string {
  for (const line of snapshot.split('\n')) {
    if (textPattern.test(line)) {
      const m = line.match(/ref=(e\d+)/);
      if (m) return m[1]!;
    }
  }
  throw new Error(`未在快照中找到 ${textPattern} 对应的 ref，快照内容：\n${snapshot.slice(0, 1500)}`);
}

describe('浏览器 ARIA 快照与 aria-ref 定位（对标 playwright-mcp）', () => {
  it('snapshot 产出 [ref=eN] 并用 ref 完成输入与点击，旧 selector 与错误提示兼容', { skip: !CHROME }, async () => {
    const server = createServer((req, res) => {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      if (req.url === '/two') {
        res.end('<html><body><h1>Second Page</h1><button id="back-home">Back</button></body></html>');
        return;
      }
      res.end(`<html><body><h1>ARIA 工作台</h1>
        <label for="task-input">任务名称</label><input id="task-input" type="text">
        <button id="add-btn" onclick="const v=document.getElementById('task-input').value;const li=document.createElement('li');li.textContent='已添加:'+v;document.getElementById('list').appendChild(li);">添加任务</button>
        <ul id="list"><li>初始任务</li></ul>
        <a href="/two" id="next-link">下一页</a>
      </body></html>`);
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const port = (server.address() as AddressInfo).port;
    const dataDir = mkdtempSync(join(tmpdir(), 'mh-aria-ref-'));
    let cleanup: (() => void) | undefined;
    const tools = new Map<string, Tool>();
    const ctx = { sessionId: 'aria-ref-test', turn: 0, sandboxRoot: dataDir, cache: {}, trace: {} };
    try {
      const config = new Map<string, unknown>([
        ['browser.enabled', true],
        ['browser.executablePath', CHROME],
        ['browser.allowPrivate', true],
        ['browser.headless', true],
      ]);
      (browserPlugin as unknown as { onLoad: (ctx: unknown) => void }).onLoad({
        config: { get: (key: string, fallback: unknown) => (config.has(key) ? config.get(key) : fallback) },
        paths: { data: dataDir },
        register(value: { kind: string; tool?: Tool & { name: string } }) {
          if (value.kind === 'tool' && value.tool) tools.set(value.tool.name, value.tool);
        },
        effect(_init: () => void, cleanupFn: () => () => void) {
          cleanup = cleanupFn();
        },
        logger: { info() {} },
      });
      assert.equal((await tools.get('browser_open')!.handler({ url: `http://127.0.0.1:${port}/` }, ctx)).ok, true);

      const snap = await tools.get('browser_snapshot')!.handler({}, ctx);
      assert.equal(snap.ok, true, String(snap.error));
      assert.equal(snap.data.mode, 'aria');
      assert.ok(snap.data.refCount > 0);
      assert.match(snap.data.snapshot, /\[ref=e\d+\]/);
      assert.match(snap.data.text, /ARIA 工作台/, '旧 text 字段保持兼容');

      const inputRef = extractRefFor(snap.data.snapshot, /textbox|任务名称/);
      const btnRef = extractRefFor(snap.data.snapshot, /button.*添加任务|添加任务.*button/);
      const typed = await tools.get('browser_type')!.handler({ ref: inputRef, text: '写周报', submit: false }, ctx);
      assert.equal(typed.ok, true, String(typed.error));
      assert.equal(typed.data.ref, inputRef);
      const clicked = await tools.get('browser_click')!.handler({ ref: btnRef }, ctx);
      assert.equal(clicked.ok, true, String(clicked.error));
      const afterClick = await tools.get('browser_snapshot')!.handler({}, ctx);
      assert.match(afterClick.data.text, /已添加:写周报/);

      // 旧 selector 调用与纯文本 mode 兼容
      const legacy = await tools.get('browser_snapshot')!.handler({ mode: 'text' }, ctx);
      assert.equal(legacy.data.mode, 'text');
      assert.equal((await tools.get('browser_type')!.handler({ selector: '#task-input', text: '用旧selector' }, ctx)).ok, true);
      assert.equal((await tools.get('browser_click')!.handler({ selector: '#add-btn' }, ctx)).ok, true);
      assert.match((await tools.get('browser_snapshot')!.handler({}, ctx)).data.text, /已添加:用旧selector/);

      // 非法 ref 明确中文报错
      const badRef = await tools.get('browser_click')!.handler({ ref: 'not-a-ref' }, ctx);
      assert.equal(badRef.ok, false);
      assert.match(String(badRef.error), /无效 ref/);
      const missingRef = await tools.get('browser_click')!.handler({ ref: 'e999999' }, ctx);
      assert.equal(missingRef.ok, false);
      assert.match(String(missingRef.error), /重新 browser_snapshot|ref/);
      await tools.get('browser_close')!.handler({}, ctx);
    } finally {
      try {
        await tools.get('browser_close')?.handler({}, ctx);
      } catch {}
      cleanup?.();
      await new Promise((r) => setTimeout(r, 1200));
      try {
        rmSync(dataDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
      } catch {}
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});
