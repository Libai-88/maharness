import { existsSync, mkdirSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { homedir } from 'node:os';
import type { Browser, BrowserContext, Page } from 'playwright-core';
import type { ToolContext } from '../../kernel/plugin-api';
import type { BrowserMockRule } from './mock-types';
import { discoverPlaywrightFfmpeg } from './video-ffmpeg';

export const MAX_NETWORK_ENTRIES = 200;
export const MAX_CONSOLE_ENTRIES = 200;
export const MAX_DIALOG_ENTRIES = 50;

export interface NetworkEntry {
  url: string;
  method: string;
  status: number;
  resourceType: string;
  at: number;
}

export interface ConsoleEntry {
  type: string;
  text: string;
  at: number;
  location?: string;
}

export interface DialogEntry {
  type: string;
  message: string;
  action: 'accepted' | 'dismissed';
  at: number;
  promptText?: string;
}

export interface DialogPolicy {
  action: 'dismiss' | 'accept';
  promptText?: string;
}

export interface BrowserSession {
  context: BrowserContext;
  browser?: Browser;
  page: Page;
  network: NetworkEntry[];
  console: ConsoleEntry[];
  dialogs: DialogEntry[];
  dialogPolicy: DialogPolicy;
  mockRules?: BrowserMockRule[];
  mockInstalled?: boolean;
  mockSeq?: number;
  traceActive?: boolean;
  traceStartedAt?: number;
  videoDir?: string;
}

export interface BrowserPageConfig {
  sessions: Map<string, BrowserSession>;
  sessionKey: (tctx: ToolContext) => string;
  ensureProxy: () => Promise<{ port: number }>;
  allowPrivate: boolean;
  persistent: boolean;
  headless: boolean;
  recordVideo?: boolean;
  executablePath?: string;
  dataDir: string;
  assertUrl: (url: string, allowPrivate: boolean) => Promise<URL>;
}

const OBSERVED_PAGES = new WeakSet<Page>();

/** 给页面挂上网络/控制台/对话框观测；同一个 Page 只挂一次，新标签页共享会话缓冲。 */
export function attachPageObservers(
  target: Page,
  network: NetworkEntry[],
  consoleEntries: ConsoleEntry[],
  dialogs: DialogEntry[],
  dialogPolicy: () => DialogPolicy,
): void {
  if (OBSERVED_PAGES.has(target)) return;
  OBSERVED_PAGES.add(target);
  target.on('response', (response) => {
    network.push({
      url: response.url(),
      method: response.request().method(),
      status: response.status(),
      resourceType: response.request().resourceType(),
      at: Date.now(),
    });
    if (network.length > MAX_NETWORK_ENTRIES) network.splice(0, network.length - MAX_NETWORK_ENTRIES);
  });
  target.on('console', (message) => {
    consoleEntries.push({
      type: message.type(),
      text: message.text().slice(0, 4_000),
      at: Date.now(),
      ...(message.location().url
        ? { location: `${message.location().url}:${message.location().lineNumber + 1}:${message.location().columnNumber + 1}` }
        : {}),
    });
    if (consoleEntries.length > MAX_CONSOLE_ENTRIES) consoleEntries.splice(0, consoleEntries.length - MAX_CONSOLE_ENTRIES);
  });
  target.on('pageerror', (error) => {
    consoleEntries.push({ type: 'pageerror', text: String(error.message ?? error).slice(0, 4_000), at: Date.now() });
    if (consoleEntries.length > MAX_CONSOLE_ENTRIES) consoleEntries.splice(0, consoleEntries.length - MAX_CONSOLE_ENTRIES);
  });
  target.on('dialog', (dialog) => {
    const policy = dialogPolicy();
    const promptText = policy.action === 'accept' ? policy.promptText : undefined;
    dialogs.push({
      type: dialog.type(),
      message: dialog.message().slice(0, 2_000),
      action: policy.action === 'accept' ? 'accepted' : 'dismissed',
      at: Date.now(),
      ...(promptText ? { promptText } : {}),
    });
    if (dialogs.length > MAX_DIALOG_ENTRIES) dialogs.splice(0, dialogs.length - MAX_DIALOG_ENTRIES);
    const handled = policy.action === 'accept' ? dialog.accept(promptText) : dialog.dismiss();
    void handled.catch(() => undefined);
  });
}

function scanBrowserRoot(root: string, preferFull: boolean): string | undefined {
  if (!root || !existsSync(root)) return undefined;
  let entries: string[];
  try {
    entries = readdirSync(root).sort().reverse();
  } catch {
    return undefined;
  }
  const dirs = entries.filter((name) => /^chromium/i.test(name));
  if (!preferFull) dirs.sort((a, b) => Number(b.includes('headless')) - Number(a.includes('headless')));
  else dirs.sort((a, b) => Number(a.includes('headless')) - Number(b.includes('headless')));
  for (const dir of dirs) {
    for (const candidate of [
      join(root, dir, 'chrome-win64', 'chrome.exe'),
      join(root, dir, 'chrome-win', 'chrome.exe'),
      join(root, dir, 'chrome-headless-shell-win64', 'chrome-headless-shell.exe'),
      join(root, dir, 'chrome-linux', 'chrome'),
      join(root, dir, 'chrome-linux64', 'chrome'),
      join(root, dir, 'chrome-headless-shell-linux64', 'chrome-headless-shell'),
      join(root, dir, 'chrome-mac', 'Chromium.app', 'Contents', 'MacOS', 'Chromium'),
    ]) {
      if (existsSync(candidate)) return candidate;
    }
  }
  return undefined;
}

function explicitBrowserPath(): string | undefined {
  const explicit = [process.env.MAHARNESS_BROWSER_PATH, process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH].filter(
    (value): value is string => !!value && existsSync(value),
  );
  return explicit[0];
}

function browserCacheRoots(extraRoots: string[]): string[] {
  const local = process.env.LOCALAPPDATA ?? join(homedir(), 'AppData', 'Local');
  const cwd = process.cwd();
  return [
    ...extraRoots,
    process.env.MAHARNESS_BROWSER_DIR,
    process.env.PLAYWRIGHT_BROWSERS_PATH,
    process.platform === 'win32' ? join(local, 'ms-playwright') : '',
    join(homedir(), '.cache', 'ms-playwright'),
    join(cwd, '..', 'pw-browsers'),
    join(cwd, '..', '..', 'pw-browsers'),
    join(cwd, 'pw-browsers'),
  ].filter((value): value is string => !!value);
}

function wellKnownBrowsers(): string[] {
  return [
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/usr/bin/google-chrome',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
  ];
}

function findBrowserInPath(): string | undefined {
  const names = process.platform === 'win32' ? ['chrome.exe', 'msedge.exe'] : ['google-chrome', 'chromium', 'chromium-browser'];
  for (const dir of (process.env.PATH ?? '').split(process.platform === 'win32' ? ';' : ':')) {
    for (const name of names) {
      const candidate = join(dir, name);
      if (existsSync(candidate)) return candidate;
    }
  }
  return undefined;
}

/**
 * 自动探测本机可用的 Chromium：显式配置/环境变量 → Playwright 缓存 → 项目同级 pw-browsers → 系统浏览器。
 * 不绑定固定版本目录，浏览器升级或换机器后仍能直接启动。
 */
export function discoverBrowserExecutable(opts: { preferFull?: boolean; extraRoots?: string[] } = {}): string | undefined {
  const explicit = explicitBrowserPath();
  if (explicit) return explicit;
  const preferFull = opts.preferFull === true;
  for (const root of browserCacheRoots(opts.extraRoots ?? [])) {
    const found = scanBrowserRoot(root, preferFull);
    if (found) return found;
  }
  if (preferFull) {
    const system = wellKnownBrowsers().find((candidate) => existsSync(candidate));
    if (system) return system;
  }
  return findBrowserInPath();
}

interface LaunchContextOptions {
  config: BrowserPageConfig;
  profileDir: string;
  executablePath: string | undefined;
  proxyOptions: Record<string, unknown>;
  videoOptions: { recordVideo?: { dir: string; size: { width: number; height: number } } };
}

async function launchBrowserContext(opts: LaunchContextOptions): Promise<{ context: BrowserContext; browser?: Browser }> {
  const { config, profileDir, executablePath, proxyOptions, videoOptions } = opts;
  const { chromium } = await import('playwright-core');
  try {
    if (config.persistent) {
      const context = await chromium.launchPersistentContext(profileDir, {
        headless: config.headless,
        executablePath,
        acceptDownloads: true,
        viewport: { width: 1280, height: 800 },
        ...proxyOptions,
        ...videoOptions,
      });
      return { context };
    }
    const browser = await chromium.launch({ headless: config.headless, executablePath, ...proxyOptions });
    const context = await browser.newContext({
      acceptDownloads: true,
      viewport: { width: 1280, height: 800 },
      ...videoOptions,
    });
    return { context, browser };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    if (/Executable doesn't exist|Failed to launch/i.test(message) && !executablePath) {
      throw new Error(
        '未找到可用的 Chromium/Chrome/Edge。请安装浏览器，或在 config.json 设置 browser.executablePath（也可设 MAHARNESS_BROWSER_PATH）。',
      );
    }
    throw err;
  }
}

export async function openBrowserPage(config: BrowserPageConfig, tctx: ToolContext): Promise<Page> {
  const key = config.sessionKey(tctx);
  const existing = config.sessions.get(key);
  if (existing) return existing.page;
  const proxy = !config.allowPrivate ? await config.ensureProxy() : undefined;
  const proxyOptions = proxy
    ? { proxy: { server: `http://127.0.0.1:${proxy.port}`, bypass: '<-loopback>' }, args: ['--proxy-bypass-list=<-loopback>'] }
    : {};
  const safeKey = key.replace(/[^a-zA-Z0-9_-]/g, '_');
  const profileDir = join(config.dataDir, 'browser-profiles', safeKey);
  mkdirSync(profileDir, { recursive: true });
  if (config.recordVideo && !discoverPlaywrightFfmpeg()) {
    throw new Error(
      '视频录制不可用：未找到 Playwright 自带 ffmpeg。请运行 `npx playwright install ffmpeg`，或在 config.json 关闭 browser.recordVideo。',
    );
  }
  const videoDir = join(config.dataDir, 'browser-evidence', safeKey, 'videos');
  if (config.recordVideo) mkdirSync(videoDir, { recursive: true });
  const videoOptions = config.recordVideo ? { recordVideo: { dir: videoDir, size: { width: 1280, height: 800 } } } : {};
  const executablePath = config.executablePath || discoverBrowserExecutable();
  const { context, browser } = await launchBrowserContext({ config, profileDir, executablePath, proxyOptions, videoOptions });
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
  const consoleEntries: ConsoleEntry[] = [];
  const dialogs: DialogEntry[] = [];
  const dialogPolicy: DialogPolicy = { action: 'dismiss' };
  const session: BrowserSession = {
    context,
    browser,
    page,
    network,
    console: consoleEntries,
    dialogs,
    dialogPolicy,
    ...(config.recordVideo ? { videoDir } : {}),
  };
  const observe = (target: Page) => attachPageObservers(target, network, consoleEntries, dialogs, () => session.dialogPolicy);
  observe(page);
  context.on('page', observe);
  config.sessions.set(key, session);
  return page;
}
