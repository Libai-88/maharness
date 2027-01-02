/**
 * scripts/bench-phase6-ux.mjs —— 前端首屏与切会话体验的同口径实测。
 *
 * 前置：npm run build:sidecar && npm --prefix ui run build
 * 运行：node --import tsx scripts/bench-phase6-ux.mjs
 *       node --import tsx scripts/bench-phase6-ux.mjs --runs=3 --json
 *
 * 每次运行都用全新临时数据目录与 Node 编译缓存启动真实 sidecar，种子 3 个会话
 * （首会话 400 条消息、其余 100 条），以 Playwright Chromium 测量：
 *   composerMs       输入框可见
 *   firstAssistantMs 首条助手气泡可见
 *   switchMs         点击切到 100 条消息会话到底部最新消息文本出现
 * 口径为 DOM 可见/文本可读时刻，不是像素级 FCP/LCP；数值受无头软件渲染波动影响，
 * 对比优化前后请在同一台机器交替运行。
 */
import { spawn } from 'node:child_process';
import { mkdtempSync, mkdirSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const rootDir = resolve(import.meta.dirname, '..');
const requireUi = createRequire(join(rootDir, 'ui', 'package.json'));
const { chromium } = requireUi('@playwright/test');
const { Store } = await import('../server/db.ts');

function readNumberArg(name, fallback, min, max) {
  const inline = process.argv.find((arg) => arg.startsWith(`--${name}=`));
  const raw = inline?.slice(name.length + 3);
  const value = Number(raw);
  return Number.isFinite(value) ? Math.min(max, Math.max(min, Math.trunc(value))) : fallback;
}

const options = {
  runs: readNumberArg('runs', 1, 1, 10),
  json: process.argv.includes('--json'),
};

async function waitHealth(port, timeoutMs = 20000) {
  const started = performance.now();
  while (performance.now() - started < timeoutMs) {
    try {
      const response = await fetch(`http://127.0.0.1:${port}/api/health`, { signal: AbortSignal.timeout(300) });
      if (response.status === 200) return;
    } catch {}
    await new Promise((resolveDelay) => setTimeout(resolveDelay, 20));
  }
  throw new Error(`sidecar 健康检查超时（端口 ${port}）`);
}

function seedSessions(dataDir) {
  const store = new Store(join(dataDir, 'agent.db'));
  const sessions = [];
  for (let index = 0; index < 3; index += 1) {
    const session = store.createSession('bench-model', 'bench-provider');
    const title = `性能会话 ${index}`;
    store.updateSession(session.id, { title });
    sessions.push({ id: session.id, title });
    const count = index === 0 ? 400 : 100;
    for (let message = 0; message < count; message += 1) {
      const role = message % 2 === 0 ? 'user' : 'assistant';
      const text =
        role === 'user'
          ? `S${index}-MSG-${message} 请检查这个长会话的分页与滚动锚点表现。`
          : `S${index}-MSG-${message} 这是助手回复，包含一些说明文字与代码片段。\n\n- 条目一\n- 条目二\n- 条目三`;
      store.addMessage({ sessionId: session.id, role, content: text });
    }
    store.updateSession(session.id, { title });
  }
  store.close();
  return sessions;
}

async function measureOnce(runIndex) {
  const root = mkdtempSync(join(tmpdir(), 'mh-ux-bench-'));
  const dataDir = join(root, 'data');
  const workspaceDir = join(root, 'ws');
  const snapshotsDir = join(root, 'snaps');
  mkdirSync(dataDir, { recursive: true });
  mkdirSync(workspaceDir, { recursive: true });
  mkdirSync(snapshotsDir, { recursive: true });
  const sessions = seedSessions(dataDir);
  const port = 39200 + ((process.pid + runIndex * 13) % 400);
  const child = spawn(process.execPath, ['scripts/dist/desktop-sidecar.mjs'], {
    cwd: rootDir,
    env: {
      ...process.env,
      PORT: String(port),
      MAHARNESS_NO_OPEN: '1',
      MAHARNESS_DESKTOP: '1',
      AUTO_STOP_IDLE_MS: '0',
      AGENT_DATA_DIR: dataDir,
      SANDBOX_ROOT: workspaceDir,
      MAHARNESS_SNAPSHOT_DIR: snapshotsDir,
      NODE_COMPILE_CACHE: join(dataDir, 'cache', 'node-compile'),
    },
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  let browser;
  try {
    await waitHealth(port);
    browser = await chromium.launch({ executablePath: chromium.executablePath(), headless: true });
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    await page.addInitScript(() => {
      window.__longtasks = [];
      new PerformanceObserver((list) => {
        for (const entry of list.getEntries()) {
          window.__longtasks.push({ start: Math.round(entry.startTime), dur: Math.round(entry.duration) });
        }
      }).observe({ entryTypes: ['longtask'] });
    });
    const started = performance.now();
    await page.goto(`http://127.0.0.1:${port}/`, { waitUntil: 'domcontentloaded' });
    await page.getByPlaceholder('跟 maharness 说点什么…（按 / 看命令）').waitFor({ timeout: 15000 });
    const composerMs = performance.now() - started;
    await page.locator('[data-testid="msg-bubble-assistant"]').first().waitFor({ timeout: 15000 });
    const firstAssistantMs = performance.now() - started;
    const bootLongtasks = await page.evaluate(() => window.__longtasks);
    await new Promise((resolveDelay) => setTimeout(resolveDelay, 1500));
    await page.evaluate(() => {
      window.__longtasks = [];
    });
    const target = sessions[1];
    const clickAt = performance.now();
    await page.locator(`[title="${target.title}"]`).first().click();
    await page.waitForFunction(() => document.body.textContent?.includes('S1-MSG-99') ?? false, null, { timeout: 10000 });
    const switchMs = performance.now() - clickAt;
    const switchInfo = await page.evaluate(() => ({
      longtasks: window.__longtasks,
      virtualRows: document.querySelectorAll('[data-virtual-row]').length,
    }));
    return {
      composerMs: Math.round(composerMs),
      firstAssistantMs: Math.round(firstAssistantMs),
      switchMs: Math.round(switchMs),
      maxBootLongtaskMs: Math.max(0, ...bootLongtasks.map((task) => task.dur)),
      maxSwitchLongtaskMs: Math.max(0, ...switchInfo.longtasks.map((task) => task.dur)),
      virtualRows: switchInfo.virtualRows,
    };
  } finally {
    await browser?.close();
    try {
      child.stdin.write('shutdown\n');
      child.stdin.end();
    } catch {}
    await new Promise((resolveDelay) => setTimeout(resolveDelay, 250));
    try {
      child.kill();
    } catch {}
    await new Promise((resolveDelay) => setTimeout(resolveDelay, 150));
    try {
      rmSync(root, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
    } catch {}
  }
}

function median(values) {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)] ?? 0;
}

const runs = [];
for (let run = 0; run < options.runs; run += 1) runs.push(await measureOnce(run));
const summary = {
  runs,
  median: {
    composerMs: median(runs.map((row) => row.composerMs)),
    firstAssistantMs: median(runs.map((row) => row.firstAssistantMs)),
    switchMs: median(runs.map((row) => row.switchMs)),
    maxBootLongtaskMs: median(runs.map((row) => row.maxBootLongtaskMs)),
    maxSwitchLongtaskMs: median(runs.map((row) => row.maxSwitchLongtaskMs)),
  },
};
if (options.json) {
  console.log(JSON.stringify(summary, null, 2));
} else {
  console.log(
    `[bench:phase6:ux] runs=${options.runs} composer=${summary.median.composerMs}ms firstAssistant=${summary.median.firstAssistantMs}ms switch=${summary.median.switchMs}ms bootLongtask=${summary.median.maxBootLongtaskMs}ms switchLongtask=${summary.median.maxSwitchLongtaskMs}ms`,
  );
  if (options.runs > 1) console.log(JSON.stringify(runs));
}
