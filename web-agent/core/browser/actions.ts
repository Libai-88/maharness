/** 浏览器扩展动作：后退/前进/刷新、悬停、下拉选择、等待条件。 */
import type { Page } from 'playwright-core';
import type { PluginContext, ToolContext } from '../../kernel/plugin-api';
import type { BrowserDeps } from './index';

type NavAction = { name: string; label: string; run: (page: Page) => Promise<unknown> };

const NAV_ACTIONS: NavAction[] = [
  { name: 'browser_back', label: '后退', run: (page) => page.goBack({ waitUntil: 'domcontentloaded', timeout: 30_000 }) },
  { name: 'browser_forward', label: '前进', run: (page) => page.goForward({ waitUntil: 'domcontentloaded', timeout: 30_000 }) },
  { name: 'browser_reload', label: '刷新', run: (page) => page.reload({ waitUntil: 'domcontentloaded', timeout: 30_000 }) },
];

async function runNav(action: NavAction, tctx: ToolContext, deps: BrowserDeps) {
  const page = deps.sessions.get(deps.sessionKey(tctx))?.page;
  if (!page) return { ok: false, error: '浏览器未打开，请先 browser_open' };
  try {
    const response = (await action.run(page)) as { status?: () => number } | null;
    const moved = !!response || action.name === 'browser_reload';
    return { ok: true, data: { moved, url: page.url(), title: await page.title(), status: response?.status?.() ?? null } };
  } catch (err) {
    return { ok: false, error: `${action.label}失败: ${err instanceof Error ? err.message : String(err)}` };
  }
}

function navTool(action: NavAction, deps: BrowserDeps) {
  return {
    version: '2.0.0',
    permissions: ['network'],
    name: action.name,
    risk: 'medium',
    costHint: 'low',
    timeoutMs: 60_000,
    approval: true,
    sideEffect: 'external',
    output: '{moved, url, title, status}',
    outputSchema: {
      type: 'object',
      required: ['moved', 'url', 'title', 'status'],
      properties: {
        moved: { type: 'boolean' },
        url: { type: 'string' },
        title: { type: 'string' },
        status: { type: ['integer', 'null'] },
      },
    },
    description: `${action.label}当前浏览器页面（等待 DOMContentLoaded）。`,
    parameters: { type: 'object', properties: {} },
    handler: (_args: unknown, tctx: ToolContext) => runNav(action, tctx, deps),
  };
}

function registerNav(ctx: PluginContext, deps: BrowserDeps): void {
  for (const action of NAV_ACTIONS) ctx.register({ kind: 'tool', tool: navTool(action, deps) as never });
}

function hoverTool(deps: BrowserDeps) {
  return {
    version: '2.0.0',
    permissions: ['network'],
    name: 'browser_hover',
    risk: 'medium',
    costHint: 'low',
    approval: true,
    sideEffect: 'external',
    outputSchema: {
      type: 'object',
      required: ['selector', 'url', 'title'],
      properties: { selector: { type: 'string' }, url: { type: 'string' }, title: { type: 'string' } },
    },
    description: '悬停在当前页面元素上，用于展开菜单、提示或触发 hover 交互。',
    parameters: {
      type: 'object',
      properties: { selector: { type: 'string', description: 'Playwright selector' } },
      required: ['selector'],
    },
    async handler(args: { selector?: string }, tctx: ToolContext) {
      const page = deps.sessions.get(deps.sessionKey(tctx))?.page;
      if (!page) return { ok: false, error: '浏览器未打开，请先 browser_open' };
      const selector = String(args.selector ?? '').trim();
      if (!selector) return { ok: false, error: '缺少 selector' };
      try {
        await page.locator(selector).first().hover({ timeout: 10_000 });
        return { ok: true, data: { selector, url: page.url(), title: await page.title() } };
      } catch (err) {
        return { ok: false, error: `悬停失败: ${err instanceof Error ? err.message : String(err)}` };
      }
    },
  };
}

function selectTool(deps: BrowserDeps) {
  return {
    version: '2.0.0',
    permissions: ['network'],
    name: 'browser_select',
    risk: 'medium',
    costHint: 'low',
    approval: true,
    sideEffect: 'external',
    output: '{selector, selected}',
    outputSchema: {
      type: 'object',
      required: ['selector', 'selected'],
      properties: { selector: { type: 'string' }, selected: { type: 'array' } },
    },
    description: '在原生 <select> 下拉框中选择一个或多个选项值（value）。',
    parameters: {
      type: 'object',
      properties: {
        selector: { type: 'string' },
        values: { type: 'array', items: { type: 'string' }, minItems: 1, maxItems: 20 },
      },
      required: ['selector', 'values'],
    },
    async handler(args: { selector?: string; values?: unknown }, tctx: ToolContext) {
      const page = deps.sessions.get(deps.sessionKey(tctx))?.page;
      if (!page) return { ok: false, error: '浏览器未打开，请先 browser_open' };
      const selector = String(args.selector ?? '').trim();
      const values = Array.isArray(args.values)
        ? args.values.filter((value): value is string => typeof value === 'string').slice(0, 20)
        : [];
      if (!selector) return { ok: false, error: '缺少 selector' };
      if (!values.length) return { ok: false, error: '缺少 values（至少一个选项值）' };
      try {
        const selected = await page.locator(selector).first().selectOption(values, { timeout: 10_000 });
        return { ok: true, data: { selector, selected } };
      } catch (err) {
        return { ok: false, error: `选择失败: ${err instanceof Error ? err.message : String(err)}` };
      }
    },
  };
}

type WaitArgs = { selector?: string; state?: string; text?: string; url?: string; timeMs?: number; timeoutMs?: number };
const WAIT_STATES = ['attached', 'detached', 'visible', 'hidden'] as const;

function parseWaitArgs(args: WaitArgs) {
  const selector = String(args.selector ?? '').trim();
  const text = String(args.text ?? '').trim();
  const urlPart = String(args.url ?? '').trim();
  const timeMs = Math.max(0, Math.min(30_000, Math.floor(Number(args.timeMs) || 0)));
  const timeout = Math.max(1000, Math.min(60_000, Math.floor(Number(args.timeoutMs) || 15_000)));
  const state = (WAIT_STATES as readonly string[]).includes(String(args.state)) ? (args.state as (typeof WAIT_STATES)[number]) : 'visible';
  return { selector, text, urlPart, timeMs, timeout, state };
}

async function runWait(page: Page, args: WaitArgs) {
  const { selector, text, urlPart, timeMs, timeout, state } = parseWaitArgs(args);
  if (!selector && !text && !urlPart && !timeMs) return { ok: false, error: '需要 selector / text / url / timeMs 之一' };
  const deadline = Date.now() + timeout;
  const remaining = () => Math.max(1, deadline - Date.now());
  const matched: string[] = [];
  const startedAt = Date.now();
  try {
    if (selector) {
      await page.locator(selector).first().waitFor({ state, timeout: remaining() });
      matched.push('selector');
    }
    if (text) {
      await page.getByText(text, { exact: false }).first().waitFor({ state: 'visible', timeout: remaining() });
      matched.push('text');
    }
    if (urlPart) {
      await page.waitForURL((current) => current.href.includes(urlPart), { timeout: remaining() });
      matched.push('url');
    }
    if (timeMs) {
      await page.waitForTimeout(Math.min(timeMs, remaining()));
      matched.push('time');
    }
    return { ok: true, data: { url: page.url(), title: await page.title(), waitedMs: Date.now() - startedAt, matched } };
  } catch (err) {
    return { ok: false, error: `等待失败: ${err instanceof Error ? err.message : String(err)}` };
  }
}

function waitTool(deps: BrowserDeps) {
  return {
    version: '2.0.0',
    permissions: ['workspace.read'],
    name: 'browser_wait_for',
    risk: 'low',
    costHint: 'low',
    timeoutMs: 60_000,
    sideEffect: 'none',
    output: '{url, title, waitedMs, matched}',
    outputSchema: {
      type: 'object',
      required: ['url', 'title', 'waitedMs', 'matched'],
      properties: {
        url: { type: 'string' },
        title: { type: 'string' },
        waitedMs: { type: 'integer' },
        matched: { type: 'array' },
      },
    },
    description: '等待页面条件满足：元素出现/消失、指定文本可见、URL 包含片段，或固定等待毫秒数。',
    parameters: {
      type: 'object',
      properties: {
        selector: { type: 'string', description: '等待该 selector 满足 state' },
        state: { type: 'string', enum: ['attached', 'detached', 'visible', 'hidden'], description: '默认 visible' },
        text: { type: 'string', description: '等待包含该文本的元素可见' },
        url: { type: 'string', description: '等待当前 URL 包含该片段' },
        timeMs: { type: 'integer', minimum: 0, maximum: 30000, description: '固定等待毫秒数' },
        timeoutMs: { type: 'integer', minimum: 1000, maximum: 60000, description: '总超时，默认 15000' },
      },
    },
    async handler(args: WaitArgs, tctx: ToolContext) {
      const page = deps.sessions.get(deps.sessionKey(tctx))?.page;
      if (!page) return { ok: false, error: '浏览器未打开，请先 browser_open' };
      return runWait(page, args);
    },
  };
}

export function registerBrowserClose(ctx: PluginContext, deps: BrowserDeps): void {
  ctx.register({
    kind: 'tool',
    tool: {
      version: '2.0.0',
      permissions: [],
      name: 'browser_close',
      risk: 'low',
      costHint: 'low',
      sideEffect: 'none',
      outputSchema: {
        type: 'object',
        required: ['closed'],
        properties: { closed: { type: 'boolean' }, note: { type: 'string' } },
      },
      description: '关闭当前会话的浏览器，释放资源。',
      parameters: { type: 'object', properties: {} },
      async handler(_args: unknown, tctx: ToolContext) {
        const key = deps.sessionKey(tctx);
        const session = deps.sessions.get(key);
        if (!session) return { ok: true, data: { closed: false, note: '当前会话没有打开的浏览器' } };
        deps.sessions.delete(key);
        await session.context.close().catch(() => undefined);
        await session.browser?.close().catch(() => undefined);
        return { ok: true, data: { closed: true } };
      },
    },
  });
}

export function registerBrowserActions(ctx: PluginContext, deps: BrowserDeps): void {
  registerNav(ctx, deps);
  for (const tool of [hoverTool(deps), selectTool(deps), waitTool(deps)]) {
    ctx.register({ kind: 'tool', tool: tool as never });
  }
}
