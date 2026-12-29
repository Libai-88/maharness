/** 浏览器 ARIA 快照与 ref 定位工具（对标 playwright-mcp：ariaSnapshot mode='ai' + Playwright 原生 aria-ref 引擎）。 */
import type { Locator, Page } from 'playwright-core';
import type { PluginContext, ToolContext, ToolDef } from '../../kernel/plugin-api';
import type { BrowserDeps } from './index';

const MAX_SNAPSHOT_CHARS = 40_000;

interface TargetArgs {
  selector?: string;
  ref?: string;
}

export interface SnapshotArgs extends TargetArgs {
  mode?: 'aria' | 'text';
  maxChars?: number;
  depth?: number;
}

export interface TypeArgs extends TargetArgs {
  text?: string;
  submit?: boolean;
}

export function normalizeAriaRef(raw: unknown): string | undefined {
  const value = String(raw ?? '')
    .trim()
    .replace(/^aria-ref=/i, '')
    .replace(/^ref=/i, '')
    .replace(/^#/, '');
  if (!value) return undefined;
  if (!/^e\d{1,7}$/.test(value)) throw new Error(`无效 ref "${value}"，应形如 e12（来自 browser_snapshot 的 [ref=e12]）`);
  return value;
}

function locateTarget(page: Page, args: TargetArgs): { locator: Locator; selector: string; ref?: string } {
  const ref = normalizeAriaRef(args.ref);
  if (ref) return { locator: page.locator(`aria-ref=${ref}`).first(), selector: `aria-ref=${ref}`, ref };
  const selector = String(args.selector ?? '').trim();
  if (!selector) throw new Error('缺少 ref 或 selector：建议先 browser_snapshot（默认输出 [ref=eN] ARIA 树）并用 ref 精确定位');
  return { locator: page.locator(selector).first(), selector };
}

function sessionPage(deps: BrowserDeps, tctx: ToolContext): Page | undefined {
  return deps.sessions.get(deps.sessionKey(tctx))?.page;
}

function limitOf(value: number | undefined, fallback: number): number {
  return Math.min(MAX_SNAPSHOT_CHARS, Math.max(500, Math.floor(Number(value) || fallback)));
}

async function buildSnapshot(page: Page, args: SnapshotArgs, deps: BrowserDeps) {
  const mode = args.mode === 'text' ? 'text' : 'aria';
  const limit = limitOf(args.maxChars, deps.maxChars);
  const ref = normalizeAriaRef(args.ref);
  // biome-ignore lint/performance/useDomNodeTextContent: 保持原有可见文本语义供旧消费者兼容
  const inner = (
    await page
      .locator('body')
      .innerText({ timeout: 10_000 })
      .catch(() => '')
  ).trim();
  const textTruncated = inner.length > limit;
  if (mode === 'text') {
    return {
      ok: true as const,
      data: {
        url: page.url(),
        title: await page.title(),
        mode,
        text: textTruncated ? inner.slice(0, limit) : inner,
        truncated: textTruncated,
      },
      evidence: [{ kind: 'url' as const, label: page.url(), ref: page.url() }],
    };
  }
  const depth = Math.min(40, Math.max(1, Math.floor(Number(args.depth) || 30)));
  const snapshot = ref
    ? await page.locator(`aria-ref=${ref}`).first().ariaSnapshot({ mode: 'ai', timeout: 10_000 })
    : await page.ariaSnapshot({ mode: 'ai', depth, timeout: 10_000 });
  const refs = new Set(Array.from(snapshot.matchAll(/\[ref=(e\d+)\]/g), (m) => m[1]));
  const snapshotTruncated = snapshot.length > limit;
  const title = await page.title();
  const url = page.url();
  return {
    ok: true as const,
    data: {
      url,
      title,
      mode,
      text: textTruncated ? inner.slice(0, limit) : inner,
      truncated: textTruncated || snapshotTruncated,
      snapshot: snapshotTruncated ? snapshot.slice(0, limit) : snapshot,
      snapshotTruncated,
      refCount: refs.size,
      hint: '点击或输入时优先把 [ref=eN] 传给 browser_click / browser_type 的 ref 参数（如 ref:"e12"）；页面跳转或 DOM 大改后重新调用 browser_snapshot 获取新 ref',
    },
    evidence: [{ kind: 'url' as const, label: title || url, ref: url }],
  };
}

async function handleSnapshot(args: SnapshotArgs, tctx: ToolContext, deps: BrowserDeps) {
  const page = sessionPage(deps, tctx);
  if (!page) return { ok: false, error: '浏览器未打开，请先 browser_open' };
  try {
    return await buildSnapshot(page, args, deps);
  } catch (err) {
    return { ok: false, error: `读取页面失败: ${err instanceof Error ? err.message : String(err)}` };
  }
}

async function handleClick(args: TargetArgs, tctx: ToolContext, deps: BrowserDeps) {
  const page = sessionPage(deps, tctx);
  if (!page) return { ok: false, error: '浏览器未打开，请先 browser_open' };
  let target: ReturnType<typeof locateTarget>;
  try {
    target = locateTarget(page, args);
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
  try {
    await target.locator.click({ timeout: 10_000 });
    return {
      ok: true,
      data: { selector: target.selector, url: page.url(), title: await page.title(), ...(target.ref ? { ref: target.ref } : {}) },
    };
  } catch (err) {
    const hint = target.ref ? '（ref 可能已随页面导航或重渲染失效，请重新 browser_snapshot 获取最新 ref）' : '';
    return { ok: false, error: `点击失败${hint}: ${err instanceof Error ? err.message : String(err)}` };
  }
}

async function handleType(args: TypeArgs, tctx: ToolContext, deps: BrowserDeps) {
  const page = sessionPage(deps, tctx);
  if (!page) return { ok: false, error: '浏览器未打开，请先 browser_open' };
  let target: ReturnType<typeof locateTarget>;
  try {
    target = locateTarget(page, args);
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
  try {
    await target.locator.fill(String(args.text ?? ''), { timeout: 10_000 });
    if (args.submit) await target.locator.press('Enter', { timeout: 10_000 });
    return {
      ok: true,
      data: {
        selector: target.selector,
        length: String(args.text ?? '').length,
        submitted: Boolean(args.submit),
        ...(target.ref ? { ref: target.ref } : {}),
      },
    };
  } catch (err) {
    const hint = target.ref ? '（ref 可能已失效，请重新 browser_snapshot）' : '';
    return { ok: false, error: `输入失败${hint}: ${err instanceof Error ? err.message : String(err)}` };
  }
}

function snapshotTool(deps: BrowserDeps): ToolDef {
  return {
    version: '2.1.0',
    permissions: ['workspace.read'],
    name: 'browser_snapshot',
    risk: 'low',
    costHint: 'low',
    sideEffect: 'read',
    contentTrust: 'untrusted',
    limits: `正文与 ARIA 快照各 ≤ ${MAX_SNAPSHOT_CHARS} 字符（默认取 browser.maxChars）`,
    output: '{url, title, mode, text, truncated, snapshot?, snapshotTruncated?, refCount?, hint?}',
    outputSchema: {
      type: 'object',
      required: ['url', 'title', 'text', 'truncated'],
      properties: {
        url: { type: 'string' },
        title: { type: 'string' },
        mode: { type: 'string' },
        text: { type: 'string' },
        truncated: { type: 'boolean' },
        snapshot: { type: 'string' },
        snapshotTruncated: { type: 'boolean' },
        refCount: { type: 'integer' },
        hint: { type: 'string' },
      },
    },
    description:
      '读取当前页面状态：默认输出带 [ref=eN] 元素引用的 ARIA 可访问性树（含 iframe 内元素），同时保留可见正文 text。点击/输入元素时优先用 ref 精确定位。',
    parameters: {
      type: 'object',
      properties: {
        mode: { type: 'string', enum: ['aria', 'text'], description: '默认 aria；text 仅返回可见正文' },
        maxChars: { type: 'integer', minimum: 500, maximum: MAX_SNAPSHOT_CHARS },
        depth: { type: 'integer', minimum: 1, maximum: 40, description: 'ARIA 树最大深度，默认 30' },
        ref: { type: 'string', description: '可选：仅读取某个 ref 元素的子树快照' },
      },
    },
    handler: (args: SnapshotArgs, tctx: ToolContext) => handleSnapshot(args, tctx, deps),
  } as ToolDef;
}

function clickTool(deps: BrowserDeps): ToolDef {
  return {
    version: '2.1.0',
    permissions: ['network'],
    name: 'browser_click',
    risk: 'medium',
    costHint: 'low',
    sideEffect: 'external',
    approval: true,
    outputSchema: {
      type: 'object',
      required: ['selector', 'url', 'title'],
      properties: { selector: { type: 'string' }, url: { type: 'string' }, title: { type: 'string' }, ref: { type: 'string' } },
    },
    description:
      '点击当前页面元素：优先传 browser_snapshot 返回的 ref（如 "e12"），或兼容 Playwright selector。点击后建议 browser_snapshot 核对状态。',
    parameters: {
      type: 'object',
      properties: {
        ref: { type: 'string', description: '元素引用 ID（形如 e12），优先于 selector' },
        selector: { type: 'string', description: '可选：Playwright selector，如 button[type=submit]' },
      },
    },
    handler: (args: TargetArgs, tctx: ToolContext) => handleClick(args, tctx, deps),
  } as ToolDef;
}

function typeTool(deps: BrowserDeps): ToolDef {
  return {
    version: '2.1.0',
    permissions: ['network'],
    name: 'browser_type',
    risk: 'medium',
    costHint: 'low',
    sideEffect: 'external',
    approval: true,
    outputSchema: {
      type: 'object',
      required: ['selector', 'length'],
      properties: { selector: { type: 'string' }, length: { type: 'integer' }, ref: { type: 'string' }, submitted: { type: 'boolean' } },
    },
    description: '在当前页面输入文本（fill），支持 ref 或 selector 定位；submit=true 时输入后按 Enter 提交。',
    parameters: {
      type: 'object',
      properties: {
        ref: { type: 'string', description: '元素引用 ID（形如 e12），优先于 selector' },
        selector: { type: 'string', description: '可选：Playwright selector' },
        text: { type: 'string' },
        submit: { type: 'boolean', description: '填入后是否按 Enter 提交' },
      },
      required: ['text'],
    },
    handler: (args: TypeArgs, tctx: ToolContext) => handleType(args, tctx, deps),
  } as ToolDef;
}

export function registerAriaBrowserTools(ctx: PluginContext, deps: BrowserDeps): void {
  ctx.register({ kind: 'tool', tool: snapshotTool(deps) });
  ctx.register({ kind: 'tool', tool: clickTool(deps) });
  ctx.register({ kind: 'tool', tool: typeTool(deps) });
}
