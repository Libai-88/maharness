import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import type { Browser, BrowserContext, Page } from 'playwright-core';
import type { ToolContext } from '../../kernel/plugin-api';

export const MAX_NETWORK_ENTRIES = 200;

export interface NetworkEntry {
  url: string;
  method: string;
  status: number;
  resourceType: string;
  at: number;
}

export interface BrowserSession {
  context: BrowserContext;
  browser?: Browser;
  page: Page;
  network: NetworkEntry[];
}

export interface BrowserPageConfig {
  sessions: Map<string, BrowserSession>;
  sessionKey: (tctx: ToolContext) => string;
  ensureProxy: () => Promise<{ port: number }>;
  allowPrivate: boolean;
  persistent: boolean;
  headless: boolean;
  executablePath?: string;
  dataDir: string;
  assertUrl: (url: string, allowPrivate: boolean) => Promise<URL>;
}

export async function openBrowserPage(config: BrowserPageConfig, tctx: ToolContext): Promise<Page> {
  const key = config.sessionKey(tctx);
  const existing = config.sessions.get(key);
  if (existing) return existing.page;
  const proxy = !config.allowPrivate ? await config.ensureProxy() : undefined;
  const proxyOptions = proxy
    ? { proxy: { server: `http://127.0.0.1:${proxy.port}`, bypass: '<-loopback>' }, args: ['--proxy-bypass-list=<-loopback>'] }
    : {};
  const { chromium } = await import('playwright-core');
  const profileDir = join(config.dataDir, 'browser-profiles', key.replace(/[^a-zA-Z0-9_-]/g, '_'));
  mkdirSync(profileDir, { recursive: true });
  let browser: Browser | undefined;
  let context: BrowserContext;
  if (config.persistent) {
    context = await chromium.launchPersistentContext(profileDir, {
      headless: config.headless,
      executablePath: config.executablePath,
      acceptDownloads: true,
      viewport: { width: 1280, height: 800 },
      ...proxyOptions,
    });
  } else {
    browser = await chromium.launch({ headless: config.headless, executablePath: config.executablePath, ...proxyOptions });
    context = await browser.newContext({ acceptDownloads: true, viewport: { width: 1280, height: 800 } });
  }
  const page = context.pages()[0] ?? (await context.newPage());
  if (!config.allowPrivate) {
    await context.route('**/*', async (route) => {
      const url = route.request().url();
      if (!/^https?:/i.test(url)) return route.continue();
      try {
        await config.assertUrl(url, false);
        await route.continue();
      } catch {
        await route.abort('blockedbyclient');
      }
    });
  }
  const network: NetworkEntry[] = [];
  page.on('response', (response) => {
    network.push({
      url: response.url(),
      method: response.request().method(),
      status: response.status(),
      resourceType: response.request().resourceType(),
      at: Date.now(),
    });
    if (network.length > MAX_NETWORK_ENTRIES) network.splice(0, network.length - MAX_NETWORK_ENTRIES);
  });
  config.sessions.set(key, { context, browser, page, network });
  return page;
}
