import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import browserPlugin from '../index';
import { discoverBrowserExecutable } from '../page';

const CHROME = process.env.MAHARNESS_TEST_BROWSER ?? discoverBrowserExecutable() ?? '';

function loadTools(dataDir: string) {
  const tools = new Map<string, any>();
  const config = new Map<string, unknown>([
    ['browser.enabled', true],
    ['browser.executablePath', CHROME],
    ['browser.allowPrivate', true],
    ['browser.headless', true],
    ['browser.persistent', false],
  ]);
  let cleanup: (() => void) | undefined;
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
  return { tools, cleanup };
}

describe('浏览器扩展工具', () => {
  it('浏览器路径自动发现不依赖固定版本目录', () => {
    if (!existsSync(process.env.MAHARNESS_TEST_BROWSER ?? '') && !discoverBrowserExecutable()) return;
    const found = discoverBrowserExecutable();
    assert.ok(found && existsSync(found), '应自动发现本机 Chromium/Chrome/Edge');
  });

  it('标签页、上传、受限求值与对话框策略（实机 Chromium）', { skip: !CHROME }, async () => {
    const server = createServer((req, res) => {
      if (req.url === '/two') {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end('<html><head><title>Page Two</title></head><body><h1>Page Two</h1></body></html>');
        return;
      }
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(
        [
          '<html><head><title>Browser Extended</title></head><body>',
          '<h1 id="title">Hello Extended</h1>',
          '<input id="file" type="file" multiple onchange="document.getElementById(\'files\').textContent=[...this.files].map(f=>f.name).join(\',\')">',
          '<div id="files"></div>',
          '<button id="alert" onclick="alert(\'hello alert\')">Alert</button>',
          "<button id=\"prompt\" onclick=\"window.promptAnswer=prompt('name?');document.getElementById('prompt-result').textContent='prompt:'+(window.promptAnswer||'null')\">Prompt</button>",
          '<div id="prompt-result"></div>',
          '</body></html>',
        ].join(''),
      );
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const port = (server.address() as AddressInfo).port;
    const dataDir = mkdtempSync(join(tmpdir(), 'mh-browser-ext-'));
    writeFileSync(join(dataDir, 'upload.txt'), 'hello upload', 'utf8');
    let tools: Map<string, any> | undefined;
    let cleanup: (() => void) | undefined;
    try {
      const loaded = loadTools(dataDir);
      tools = loaded.tools;
      cleanup = loaded.cleanup;
      assert.equal(tools.get('browser_upload').approval, true);
      assert.equal(tools.get('browser_evaluate').approval, true);
      assert.equal(tools.get('browser_upload').sideEffect, 'external');
      assert.equal(tools.get('browser_evaluate').contentTrust, 'untrusted');
      const tabsTool = tools.get('browser_tabs');
      assert.equal(tabsTool.assessApproval({ action: 'list' }).needsApproval, false);
      assert.equal(tabsTool.assessApproval({ action: 'open', url: `http://127.0.0.1:${port}/two` }).needsApproval, true);
      const dialogTool = tools.get('browser_dialog');
      assert.equal(dialogTool.assessApproval({ action: 'list' }).needsApproval, false);
      assert.equal(dialogTool.assessApproval({ action: 'set_policy', policy: 'accept' }).needsApproval, true);

      const ctx = { sessionId: 'browser-ext-test', turn: 0, sandboxRoot: dataDir, cache: {}, trace: {} };
      const open = await tools.get('browser_open').handler({ url: `http://127.0.0.1:${port}/` }, ctx);
      assert.equal(open.ok, true, open.error);
      const listed = await tabsTool.handler({ action: 'list' }, ctx);
      assert.equal(listed.ok, true, listed.error);
      assert.equal(listed.data.count, 1);
      assert.equal(listed.data.tabs[0].active, true);

      const opened = await tabsTool.handler({ action: 'open', url: `http://127.0.0.1:${port}/two` }, ctx);
      assert.equal(opened.ok, true, opened.error);
      assert.equal(opened.data.activeIndex, 1);
      assert.match(opened.data.url, /\/two$/);
      assert.equal(opened.data.count, 2);
      const switched = await tabsTool.handler({ action: 'switch', index: 0 }, ctx);
      assert.equal(switched.ok, true, switched.error);
      assert.match(switched.data.url, new RegExp(`:${port}/?$`));
      const closed = await tabsTool.handler({ action: 'close', index: 1 }, ctx);
      assert.equal(closed.ok, true, closed.error);
      assert.equal(closed.data.count, 1);
      assert.equal(closed.data.closed.title, 'Page Two');
      const lastClose = await tabsTool.handler({ action: 'close' }, ctx);
      assert.equal(lastClose.ok, false);
      assert.match(lastClose.error, /至少保留一个标签页/);

      const evaluated = await tools.get('browser_evaluate').handler({ script: 'document.title' }, ctx);
      assert.equal(evaluated.ok, true, evaluated.error);
      assert.equal(evaluated.data.result, '"Browser Extended"');
      assert.equal(evaluated.data.type, 'string');
      assert.equal(evaluated.data.truncated, false);
      const blockedEval = await tools.get('browser_evaluate').handler({ script: "fetch('file:///C:/Windows/win.ini')" }, ctx);
      assert.equal(blockedEval.ok, false);
      assert.match(blockedEval.error, /本地文件|内部协议/);

      const uploaded = await tools.get('browser_upload').handler({ selector: '#file', paths: ['upload.txt'] }, ctx);
      assert.equal(uploaded.ok, true, uploaded.error);
      assert.equal(uploaded.data.count, 1);
      assert.equal(uploaded.data.files[0].filename, 'upload.txt');
      const afterUpload = await tools.get('browser_snapshot').handler({}, ctx);
      assert.match(afterUpload.data.text, /upload\.txt/);
      const escapeUpload = await tools.get('browser_upload').handler({ selector: '#file', paths: ['../escape.txt'] }, ctx);
      assert.equal(escapeUpload.ok, false);
      assert.match(escapeUpload.error, /越界|拒绝/);

      assert.equal((await tools.get('browser_click').handler({ selector: '#alert' }, ctx)).ok, true);
      const dialogs = await dialogTool.handler({ action: 'list' }, ctx);
      assert.equal(dialogs.ok, true, dialogs.error);
      assert.equal(dialogs.data.policy.action, 'dismiss');
      assert.equal(dialogs.data.entries[0].type, 'alert');
      assert.equal(dialogs.data.entries[0].message, 'hello alert');
      assert.equal(dialogs.data.entries[0].action, 'dismissed');

      const policy = await dialogTool.handler({ action: 'set_policy', policy: 'accept', promptText: 'Agent' }, ctx);
      assert.equal(policy.ok, true, policy.error);
      assert.equal((await tools.get('browser_click').handler({ selector: '#prompt' }, ctx)).ok, true);
      const promptSnapshot = await tools.get('browser_snapshot').handler({}, ctx);
      assert.match(promptSnapshot.data.text, /prompt:Agent/);
      const accepted = await dialogTool.handler({ action: 'list' }, ctx);
      assert.ok(
        accepted.data.entries.some(
          (entry: { action: string; promptText?: string }) => entry.action === 'accepted' && entry.promptText === 'Agent',
        ),
      );
      const cleared = await dialogTool.handler({ action: 'clear' }, ctx);
      assert.equal(cleared.data.cleared >= 2, true);
      assert.equal((await tools.get('browser_close').handler({}, ctx)).data.closed, true);
    } finally {
      cleanup?.();
      rmSync(dataDir, { recursive: true, force: true });
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});
