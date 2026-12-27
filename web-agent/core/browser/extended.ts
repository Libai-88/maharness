/** 浏览器扩展工具：多标签页、文件上传、受限脚本求值与对话框策略。 */
import { statSync } from 'node:fs';
import { basename } from 'node:path';
import type { Page } from 'playwright-core';
import type { PluginContext, ToolContext } from '../../kernel/plugin-api';
import { isReadDeniedFor, resolveToolPath } from '../tools-fs/sdk';
import { attachPageObservers, MAX_DIALOG_ENTRIES, type BrowserSession, type DialogPolicy } from './page';
import type { BrowserDeps } from './index';

const MAX_TABS = 20;
const MAX_UPLOAD_FILES = 10;
const MAX_UPLOAD_BYTES = 25 * 1024 * 1024;
const MAX_UPLOAD_TOTAL_BYTES = 100 * 1024 * 1024;
const MAX_EVALUATE_SCRIPT = 20_000;
const MAX_EVALUATE_RESULT = 8_000;

async function tabInfo(session: BrowserSession, page: Page, index: number) {
  let title = '';
  try {
    title = (await page.title()).slice(0, 200);
  } catch {
    /* 页面可能正在导航 */
  }
  return { index, url: page.url(), title, active: page === session.page };
}

async function listTabs(session: BrowserSession) {
  const pages = session.context.pages().filter((page) => !page.isClosed());
  return Promise.all(pages.slice(0, MAX_TABS).map((page, index) => tabInfo(session, page, index)));
}

function openTabPages(session: BrowserSession): Page[] {
  return session.context.pages().filter((page) => !page.isClosed());
}

async function openNewTab(session: BrowserSession, pages: Page[], args: { url?: string }, deps: BrowserDeps) {
  if (pages.length >= MAX_TABS) return { ok: false as const, error: `标签页已达上限（${MAX_TABS}）` };
  let url: URL | undefined;
  try {
    if (String(args.url ?? '').trim()) url = await deps.assertUrl(String(args.url), deps.allowPrivate);
  } catch (err) {
    return { ok: false as const, error: `URL 校验失败: ${err instanceof Error ? err.message : String(err)}` };
  }
  const next = await session.context.newPage();
  attachPageObservers(next, session.network, session.console, session.dialogs, () => session.dialogPolicy);
  try {
    if (url) await next.goto(url.toString(), { waitUntil: 'domcontentloaded', timeout: 30_000 });
  } catch (err) {
    await next.close().catch(() => undefined);
    return { ok: false as const, error: `新标签页打开失败: ${err instanceof Error ? err.message : String(err)}` };
  }
  session.page = next;
  const tabs = await listTabs(session);
  const active = tabs.find((tab) => tab.active);
  return {
    ok: true as const,
    data: { activeIndex: active?.index ?? 0, url: next.url(), title: active?.title ?? '', count: tabs.length, tabs },
  };
}

async function switchTab(session: BrowserSession, pages: Page[], rawIndex: number | undefined) {
  const index = Math.floor(Number(rawIndex));
  if (!Number.isInteger(index) || index < 0 || index >= pages.length) {
    return { ok: false as const, error: `index 越界（0..${Math.max(0, pages.length - 1)}）` };
  }
  const target = pages[index]!;
  session.page = target;
  await target.bringToFront().catch(() => undefined);
  return { ok: true as const, data: { activeIndex: index, url: target.url(), title: (await tabInfo(session, target, index)).title } };
}

async function closeTab(session: BrowserSession, pages: Page[], rawIndex: number | undefined) {
  if (pages.length <= 1) return { ok: false as const, error: '至少保留一个标签页；结束会话请用 browser_close' };
  const activeIndex = Math.max(0, pages.indexOf(session.page));
  const index = rawIndex === undefined ? activeIndex : Math.floor(Number(rawIndex));
  if (!Number.isInteger(index) || index < 0 || index >= pages.length) {
    return { ok: false as const, error: `index 越界（0..${pages.length - 1}）` };
  }
  const closing = pages[index]!;
  const closedInfo = await tabInfo(session, closing, index);
  await closing.close();
  if (closing === session.page) {
    const remaining = openTabPages(session);
    session.page = remaining[Math.min(index, remaining.length - 1)]!;
  }
  const active = Math.max(0, openTabPages(session).indexOf(session.page));
  return { ok: true as const, data: { closed: closedInfo, activeIndex: active, count: pages.length - 1 } };
}

async function runTabs(args: { action?: string; index?: number; url?: string }, tctx: ToolContext, deps: BrowserDeps) {
  const session = deps.sessions.get(deps.sessionKey(tctx));
  if (!session) return { ok: false, error: '浏览器未打开，请先 browser_open' };
  const action = String(args.action ?? 'list').trim();
  if (!['list', 'switch', 'open', 'close'].includes(action)) return { ok: false, error: 'action 仅支持 list / switch / open / close' };
  const pages = openTabPages(session);
  if (action === 'list') {
    const tabs = await listTabs(session);
    return { ok: true, data: { count: tabs.length, tabs } };
  }
  if (action === 'open') return openNewTab(session, pages, args, deps);
  if (action === 'switch') return switchTab(session, pages, args.index);
  return closeTab(session, pages, args.index);
}

type UploadResolution =
  | { ok: true; files: string[]; summary: { filename: string; bytes: number }[]; totalBytes: number }
  | { ok: false; error: string };

function resolveUploadFiles(rawPaths: string[], tctx: ToolContext): UploadResolution {
  const files: string[] = [];
  const summary: { filename: string; bytes: number }[] = [];
  let totalBytes = 0;
  for (const raw of rawPaths) {
    let file: string;
    try {
      file = resolveToolPath(tctx, raw);
    } catch (err) {
      return { ok: false, error: `上传路径越界: ${raw}（${err instanceof Error ? err.message : String(err)}）` };
    }
    if (isReadDeniedFor(tctx, file, tctx.sandboxRoot)) return { ok: false, error: `上传被拒绝：文件属于敏感路径 ${raw}` };
    if (!statSync(file, { throwIfNoEntry: false })?.isFile()) return { ok: false, error: `上传文件不存在或不是文件: ${raw}` };
    const stats = statSync(file);
    if (stats.size > MAX_UPLOAD_BYTES) return { ok: false, error: `文件超过 25MB 上限: ${raw}` };
    totalBytes += stats.size;
    if (totalBytes > MAX_UPLOAD_TOTAL_BYTES) return { ok: false, error: '上传文件总大小超过 100MB 上限' };
    files.push(file);
    summary.push({ filename: basename(file), bytes: stats.size });
  }
  return { ok: true, files, summary, totalBytes };
}

async function runUpload(args: { selector?: string; paths?: unknown }, tctx: ToolContext, deps: BrowserDeps) {
  const page = deps.sessions.get(deps.sessionKey(tctx))?.page;
  if (!page) return { ok: false, error: '浏览器未打开，请先 browser_open' };
  const selector = String(args.selector ?? '').trim();
  const rawPaths = Array.isArray(args.paths) ? args.paths.filter((value): value is string => typeof value === 'string') : [];
  if (!selector) return { ok: false, error: '缺少 selector' };
  if (!rawPaths.length) return { ok: false, error: '缺少 paths（至少一个文件路径）' };
  if (rawPaths.length > MAX_UPLOAD_FILES) return { ok: false, error: `单次最多上传 ${MAX_UPLOAD_FILES} 个文件` };
  const resolved = resolveUploadFiles(rawPaths, tctx);
  if (!resolved.ok) return { ok: false, error: resolved.error };
  try {
    await page.locator(selector).first().setInputFiles(resolved.files, { timeout: 10_000 });
    return { ok: true, data: { selector, count: resolved.files.length, bytes: resolved.totalBytes, files: resolved.summary } };
  } catch (err) {
    return { ok: false, error: `上传失败: ${err instanceof Error ? err.message : String(err)}` };
  }
}

function evaluateGuard(script: string, page: Page): string | null {
  let protocol = '';
  try {
    protocol = new URL(page.url()).protocol;
  } catch {
    /* about:blank 的 URL 可解析为 about: */
  }
  if (protocol && protocol !== 'http:' && protocol !== 'https:' && protocol !== 'about:') {
    return `拒绝在 ${protocol} 页面执行脚本（仅允许 http/https/about:blank）`;
  }
  if (/(?:file:\/\/|filesystem:|chrome:\/\/|devtools:\/\/|resource:\/\/|jar:)/i.test(script)) {
    return '拒绝访问本地文件或浏览器内部协议';
  }
  if (script.length > MAX_EVALUATE_SCRIPT) return `脚本超过 ${MAX_EVALUATE_SCRIPT} 字符上限`;
  return null;
}

function serializeEvaluate(value: unknown): string {
  try {
    const json = JSON.stringify(value);
    return json === undefined ? String(value) : json;
  } catch {
    return String(value);
  }
}

async function runEvaluate(args: { script?: string }, tctx: ToolContext, deps: BrowserDeps) {
  const page = deps.sessions.get(deps.sessionKey(tctx))?.page;
  if (!page) return { ok: false, error: '浏览器未打开，请先 browser_open' };
  const script = String(args.script ?? '').trim();
  if (!script) return { ok: false, error: '缺少 script' };
  const denied = evaluateGuard(script, page);
  if (denied) return { ok: false, error: denied };
  try {
    const value = await page.evaluate(script);
    const text = serializeEvaluate(value);
    const truncated = text.length > MAX_EVALUATE_RESULT;
    return {
      ok: true,
      data: { result: truncated ? text.slice(0, MAX_EVALUATE_RESULT) : text, type: typeof value, truncated, url: page.url() },
    };
  } catch (err) {
    return { ok: false, error: `脚本执行失败: ${err instanceof Error ? err.message : String(err)}` };
  }
}

async function runDialog(
  args: { action?: string; policy?: string; promptText?: string; max?: number },
  tctx: ToolContext,
  deps: BrowserDeps,
) {
  const session = deps.sessions.get(deps.sessionKey(tctx));
  if (!session) return { ok: false, error: '浏览器未打开，请先 browser_open' };
  const action = String(args.action ?? 'list').trim();
  if (action === 'list') {
    const max = Math.max(1, Math.min(MAX_DIALOG_ENTRIES, Math.floor(Number(args.max) || 20)));
    const entries = session.dialogs.slice(-max);
    return { ok: true, data: { count: entries.length, total: session.dialogs.length, policy: session.dialogPolicy, entries } };
  }
  if (action === 'set_policy') {
    const policy = String(args.policy ?? '').trim();
    if (policy !== 'dismiss' && policy !== 'accept') return { ok: false, error: 'policy 仅支持 dismiss / accept' };
    const promptText = String(args.promptText ?? '').slice(0, 2_000);
    const next: DialogPolicy = { action: policy, ...(policy === 'accept' && promptText ? { promptText } : {}) };
    session.dialogPolicy = next;
    return { ok: true, data: { policy: next } };
  }
  if (action === 'clear') {
    const cleared = session.dialogs.length;
    session.dialogs.length = 0;
    return { ok: true, data: { cleared } };
  }
  return { ok: false, error: 'action 仅支持 list / set_policy / clear' };
}

function registerTabs(ctx: PluginContext, deps: BrowserDeps): void {
  ctx.register({
    kind: 'tool',
    tool: {
      version: '2.0.0',
      permissions: ['network'],
      name: 'browser_tabs',
      risk: 'medium',
      costHint: 'low',
      timeoutMs: 60_000,
      sideEffect: 'external',
      assessApproval(args) {
        const action = String((args as { action?: string } | undefined)?.action ?? 'list');
        return action === 'list'
          ? { needsApproval: false, reason: '' }
          : { needsApproval: true, reason: `浏览器标签页操作（${action}）可能改变当前页面或打开外部地址` };
      },
      output: '{tabs, activeIndex?, url?, title?, count?, closed?}',
      outputSchema: { type: 'object' },
      description: '管理浏览器标签页：list 查看全部标签页，switch 切换（按 index），open 打开新标签页（可选 url），close 关闭指定标签页。',
      parameters: {
        type: 'object',
        properties: {
          action: { type: 'string', enum: ['list', 'switch', 'open', 'close'] },
          index: { type: 'integer', minimum: 0, maximum: MAX_TABS - 1 },
          url: { type: 'string', description: 'open 时可选：要打开的 http/https URL' },
        },
      },
      handler: (args: { action?: string; index?: number; url?: string }, tctx: ToolContext) => runTabs(args, tctx, deps),
    },
  });
}

function registerUpload(ctx: PluginContext, deps: BrowserDeps): void {
  ctx.register({
    kind: 'tool',
    tool: {
      version: '2.0.0',
      permissions: ['workspace.read', 'network'],
      name: 'browser_upload',
      risk: 'high',
      costHint: 'medium',
      timeoutMs: 60_000,
      approval: true,
      sideEffect: 'external',
      output: '{selector, count, bytes, files: [{filename, bytes}]}',
      outputSchema: { type: 'object' },
      limits: '仅沙箱工作区内文件；拒绝敏感路径；单文件 ≤25MB、最多 10 个',
      description: '向页面的 <input type="file"> 上传本地文件。上传属于外发操作，必须经用户审批且仅允许沙箱内非敏感文件。',
      parameters: {
        type: 'object',
        properties: {
          selector: { type: 'string', description: '文件输入框 selector' },
          paths: { type: 'array', items: { type: 'string' }, minItems: 1, maxItems: MAX_UPLOAD_FILES },
        },
        required: ['selector', 'paths'],
      },
      handler: (args: { selector?: string; paths?: unknown }, tctx: ToolContext) => runUpload(args, tctx, deps),
    },
  });
}

function registerEvaluate(ctx: PluginContext, deps: BrowserDeps): void {
  ctx.register({
    kind: 'tool',
    tool: {
      version: '2.0.0',
      permissions: ['network'],
      name: 'browser_evaluate',
      risk: 'high',
      costHint: 'medium',
      timeoutMs: 60_000,
      approval: true,
      sideEffect: 'external',
      contentTrust: 'untrusted',
      output: '{result, type, truncated, url}',
      outputSchema: {
        type: 'object',
        required: ['result', 'type', 'truncated', 'url'],
        properties: { result: { type: 'string' }, type: { type: 'string' }, truncated: { type: 'boolean' }, url: { type: 'string' } },
      },
      limits: '仅 http/https 或 about:blank 页面；禁止 file:// 与浏览器内部协议；脚本 ≤20000 字符；结果 ≤8000 字符',
      description: '在当前页面上下文执行 JavaScript 表达式并返回 JSON 结果。仅用于调试/提取页面数据，禁止读取本地文件。',
      parameters: {
        type: 'object',
        properties: { script: { type: 'string', description: 'JavaScript 表达式，例如 document.title' } },
        required: ['script'],
      },
      handler: (args: { script?: string }, tctx: ToolContext) => runEvaluate(args, tctx, deps),
    },
  });
}

function registerDialog(ctx: PluginContext, deps: BrowserDeps): void {
  ctx.register({
    kind: 'tool',
    tool: {
      version: '2.0.0',
      permissions: ['workspace.read'],
      name: 'browser_dialog',
      risk: 'medium',
      costHint: 'low',
      sideEffect: 'external',
      assessApproval(args) {
        const action = String((args as { action?: string } | undefined)?.action ?? 'list');
        return action === 'set_policy'
          ? { needsApproval: true, reason: '修改对话框自动处理策略会影响后续页面的 alert/confirm/prompt 行为' }
          : { needsApproval: false, reason: '' };
      },
      output: '{count, total, policy, entries} 或 {policy} 或 {cleared}',
      outputSchema: { type: 'object' },
      description: '查看并配置浏览器对话框处理：默认自动 dismiss；set_policy 可改为 accept（prompt 可带 promptText）；clear 清空记录。',
      parameters: {
        type: 'object',
        properties: {
          action: { type: 'string', enum: ['list', 'set_policy', 'clear'] },
          policy: { type: 'string', enum: ['dismiss', 'accept'] },
          promptText: { type: 'string', maxLength: 2000 },
          max: { type: 'integer', minimum: 1, maximum: MAX_DIALOG_ENTRIES },
        },
      },
      handler: (args: { action?: string; policy?: string; promptText?: string; max?: number }, tctx: ToolContext) =>
        runDialog(args, tctx, deps),
    },
  });
}

export function registerBrowserExtended(ctx: PluginContext, deps: BrowserDeps): void {
  registerTabs(ctx, deps);
  registerUpload(ctx, deps);
  registerEvaluate(ctx, deps);
  registerDialog(ctx, deps);
}
