/**
 * scripts/bench-desktop-startup.mjs —— 桌面端启动分段基准（真实 Tauri 可执行文件）。
 *
 * 以全新临时数据目录 / Node 编译缓存 / WebView 数据目录启动已构建的桌面端，读取
 * MAHARNESS_DESKTOP_TRACE 输出的毫秒里程碑：run 进入 → window built → splash 首帧 →
 * sidecar ready → 跳转 → 主界面 page finished。默认对比：
 *   early  = sidecar 在创建窗口前并行启动（新的默认行为）
 *   serial = 设置 MAHARNESS_DESKTOP_SERIAL_START=1（旧行为：窗口/tray 完成后再启动 sidecar）
 * 以交替顺序各跑 N 轮取中位，结束时用 taskkill /T /F 回收整棵进程树。
 *
 * 口径边界：run() 进入为 0ms，不含 exe 加载与 OS 调度；数据目录全新但不清理系统文件缓存；
 * splash-first-frame 来自 splash 首次 requestAnimationFrame 回调，主界面 page finished 来自
 * WebView on_page_load Finished（DOM load 完成），不冒充像素级 FCP。
 *
 *   node scripts/bench-desktop-startup.mjs --runs=3
 *   node scripts/bench-desktop-startup.mjs --exe=... --json
 */
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { performance } from 'node:perf_hooks';

function parseArgs(argv) {
  const get = (name, fallback) => {
    const inline = argv.find((arg) => arg.startsWith(`--${name}=`));
    if (inline) return inline.slice(name.length + 3);
    const idx = argv.indexOf(`--${name}`);
    return idx >= 0 && argv[idx + 1] && !argv[idx + 1].startsWith('--') ? argv[idx + 1] : fallback;
  };
  return {
    exe: resolve(get('exe', findBuiltExe())),
    runs: Math.max(1, Number(get('runs', 3)) || 3),
    json: argv.includes('--json'),
  };
}

function findBuiltExe() {
  const desktopRoot = resolve(import.meta.dirname, '..');
  const portableRoot = join(desktopRoot, 'dist-portable');
  if (existsSync(portableRoot)) {
    for (const name of readdirSync(portableRoot).sort().reverse()) {
      if (!name.endsWith('-win-x64')) continue;
      const exe = join(portableRoot, name, 'maharness-desktop.exe');
      if (existsSync(exe)) return exe;
    }
  }
  return join(desktopRoot, 'src-tauri', 'target', 'release', 'maharness-desktop.exe');
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function median(values) {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)] ?? 0;
}

function parseTrace(text) {
  const milestones = {};
  const record = (key, ms) => {
    if (milestones[key] === undefined) milestones[key] = ms;
  };
  for (const line of text.split(/\r?\n/)) {
    const match = /^\[\+(\d+)ms\] (.*)$/.exec(line);
    if (!match) continue;
    const ms = Number(match[1]);
    const message = match[2];
    if (message.startsWith('setup: manager ready data=')) record('managerReady', ms);
    else if (message.startsWith('sidecar: spawned pid=')) record('sidecarSpawned', ms);
    else if (message === 'setup: window built, tray ready') record('windowBuilt', ms);
    else if (message === 'mark: splash-first-frame') record('splashFirstFrame', ms);
    else if (message.startsWith('sidecar: ready at ')) record('sidecarReady', ms);
    else if (message.startsWith('monitor: navigate dispatch')) record('navigate', ms);
    else if (/^page: finished url=http:\/\/127\.0\.0\.1:\d+/.test(message)) record('mainPageFinished', ms);
  }
  return milestones;
}

function readTrace(path) {
  try {
    return parseTrace(readFileSync(path, 'utf8'));
  } catch {
    return {};
  }
}

function killTree(pid) {
  try {
    execFileSync('taskkill', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore' });
  } catch {
    /* 已退出 */
  }
}

async function runOnce(exe, mode, index) {
  const root = mkdtempSync(join(tmpdir(), `mh-bench-desktop-${mode}-`));
  const dataDir = join(root, 'data');
  const workspaceDir = join(root, 'workspace');
  const tracePath = join(root, 'trace.log');
  mkdirSync(dataDir, { recursive: true });
  mkdirSync(workspaceDir, { recursive: true });
  const env = {
    ...process.env,
    MAHARNESS_DESKTOP_TRACE: tracePath,
    MAHARNESS_DESKTOP_DATA_DIR: dataDir,
    MAHARNESS_WORKSPACE: workspaceDir,
  };
  if (mode === 'serial') env.MAHARNESS_DESKTOP_SERIAL_START = '1';
  else delete env.MAHARNESS_DESKTOP_SERIAL_START;

  const startedAt = performance.now();
  const child = spawn(exe, [], { env, stdio: 'ignore', windowsHide: false });
  let exitCode = null;
  child.once('exit', (code) => {
    exitCode = code;
  });
  let milestones = {};
  try {
    while (performance.now() - startedAt < 30_000) {
      milestones = readTrace(tracePath);
      if (milestones.mainPageFinished !== undefined) break;
      if (exitCode !== null) break;
      await sleep(15);
    }
    const elapsed = Number((performance.now() - startedAt).toFixed(0));
    if (milestones.mainPageFinished === undefined) {
      const traceText = existsSync(tracePath) ? readFileSync(tracePath, 'utf8') : '(无 trace)';
      throw new Error(`${mode} 第 ${index + 1} 轮未在 30s 内完成主界面加载：\n${traceText}`);
    }
    return {
      mode,
      milestones,
      observerWallMs: elapsed,
    };
  } finally {
    if (child.exitCode === null) killTree(child.pid);
    await sleep(120);
    try {
      rmSync(root, { recursive: true, force: true, maxRetries: 4, retryDelay: 120 });
    } catch {
      /* 临时目录残留不掩盖测试结果 */
    }
  }
}

function summarizeMode(runs) {
  const keys = ['managerReady', 'sidecarSpawned', 'windowBuilt', 'splashFirstFrame', 'sidecarReady', 'navigate', 'mainPageFinished'];
  const summary = {};
  for (const key of keys) {
    const values = runs.map((run) => run.milestones[key]).filter((value) => typeof value === 'number');
    summary[key] = values.length === runs.length ? median(values) : null;
  }
  return summary;
}

function formatTable(report) {
  const lines = [`[bench:desktop] exe=${report.exe} runs=${report.runs} (ms, median)`];
  for (const mode of ['early', 'serial']) {
    const row = report.modes[mode];
    lines.push(
      `[bench:desktop] ${mode.padEnd(6)} windowBuilt=${row.windowBuilt} splashFirstFrame=${row.splashFirstFrame} sidecarReady=${row.sidecarReady} navigate=${row.navigate} mainPageFinished=${row.mainPageFinished}`,
    );
  }
  const early = report.modes.early;
  const serial = report.modes.serial;
  if (early?.mainPageFinished && serial?.mainPageFinished) {
    lines.push(
      `[bench:desktop] mainPageFinished early=${early.mainPageFinished}ms serial=${serial.mainPageFinished}ms delta=${round(serial.mainPageFinished - early.mainPageFinished)}ms`,
    );
  }
  return lines.join('\n');
}

function round(value) {
  return Number(value.toFixed(1));
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  if (!existsSync(options.exe)) {
    console.error(`[bench:desktop] 找不到桌面端可执行文件：${options.exe}，请先运行 build:desktop`);
    process.exit(2);
  }
  const runs = { early: [], serial: [] };
  for (let i = 0; i < options.runs; i += 1) {
    const order = i % 2 === 0 ? ['early', 'serial'] : ['serial', 'early'];
    for (const mode of order) runs[mode].push(await runOnce(options.exe, mode, i));
  }
  const report = {
    exe: options.exe,
    runs: options.runs,
    modes: { early: summarizeMode(runs.early), serial: summarizeMode(runs.serial) },
  };
  if (options.json) console.log(JSON.stringify(report, null, 2));
  else console.log(formatTable(report));
}

await main();
