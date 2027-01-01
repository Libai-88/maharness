/**
 * scripts/bench-sidecar-startup.mjs —— 桌面 sidecar 就绪耗时基准（与 Rust 桌面壳同口径）。
 *
 * 以与桌面壳一致的方式启动后端（优先预编译 `scripts/dist/desktop-sidecar.mjs`，否则回退
 * `node --import tsx scripts/desktop-sidecar.ts`），按 20ms 轮询 /api/health，记录首个
 * 200 {"ok":true} 的端到端耗时与进程 RSS。首次用全新数据/快照目录测冷启动，随后复用同一
 * 目录测热启动中位数；默认 3 轮，不触碰用户真实数据。
 *
 *   node scripts/bench-sidecar-startup.mjs
 *   node scripts/bench-sidecar-startup.mjs --launch=bundle|import|cli --runs=5 --json
 */
import { spawn, execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { performance } from 'node:perf_hooks';

const here = dirname(fileURLToPath(import.meta.url));
const defaultServerRoot = join(here, '..', '..', 'web-agent');

function parseArgs(argv) {
  const get = (name, fallback) => {
    const inline = argv.find((arg) => arg.startsWith(`--${name}=`));
    return inline ? inline.slice(name.length + 3) : fallback;
  };
  const rawLaunch = get('launch', 'auto');
  const launch = ['auto', 'bundle', 'import', 'cli'].includes(rawLaunch) ? rawLaunch : 'auto';
  return {
    runs: Math.max(1, Number(get('runs', 3)) || 3),
    launch,
    serverRoot: get('server-root', defaultServerRoot),
    json: argv.includes('--json'),
  };
}

const options = parseArgs(process.argv.slice(2));
const serverRoot = options.serverRoot;
const bundleEntry = join(serverRoot, 'scripts', 'dist', 'desktop-sidecar.mjs');
const resolvedLaunch =
  options.launch === 'auto' ? (existsSync(bundleEntry) ? 'bundle' : 'import') : options.launch;

function freePort() {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const port = server.address().port;
      server.close(() => resolve(port));
    });
  });
}

function healthCheck(port) {
  return new Promise((resolve) => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 350);
    fetch(`http://127.0.0.1:${port}/api/health`, { signal: controller.signal })
      .then(async (res) => {
        const body = await res.text();
        resolve(res.status === 200 && body.includes('"ok":true'));
      })
      .catch(() => resolve(false))
      .finally(() => clearTimeout(timer));
  });
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function rssMb(pid) {
  try {
    if (process.platform === 'win32') {
      // 旧版 `tsx cli.mjs` 会再 fork 一个 node 子进程：按 PID 树汇总，避免只量到父进程或漏掉子进程。
      const script = [
        "$procs = Get-CimInstance Win32_Process -Filter \"Name='node.exe'\" | Select-Object ProcessId,ParentProcessId,WorkingSetSize",
        `$ids = @(${pid})`,
        'do { $next = @($procs | Where-Object { $ids -contains $_.ParentProcessId -and $ids -notcontains $_.ProcessId } | ForEach-Object { $_.ProcessId }); $ids += $next } while ($next.Count -gt 0)',
        '($procs | Where-Object { $ids -contains $_.ProcessId } | Measure-Object WorkingSetSize -Sum).Sum',
      ].join('; ');
      const out = execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { encoding: 'utf8' });
      return Math.round(Number(out.trim()) / 1024 / 1024);
    }
    const out = execFileSync('ps', ['-o', 'rss=', '-p', String(pid)], { encoding: 'utf8' });
    return Math.round(Number(out.trim()) / 1024);
  } catch {
    return 0;
  }
}

async function stopSidecar(child) {
  if (child.exitCode !== null) return;
  try {
    child.stdin.write('shutdown\n');
    child.stdin.end();
  } catch {
    /* 进程可能已退出 */
  }
  const stopped = await Promise.race([
    new Promise((resolve) => child.once('exit', () => resolve(true))),
    sleep(3000).then(() => false),
  ]);
  if (stopped) return;
  if (process.platform === 'win32') {
    try {
      execFileSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' });
    } catch {
      /* 忽略 */
    }
  } else {
    child.kill('SIGKILL');
  }
}

async function measureOnce(root, runIndex) {
  const dataDir = join(root, 'data');
  const workspaceDir = join(root, 'ws');
  const snapshotsDir = join(root, 'snapshots');
  const logPath = join(root, `sidecar-${runIndex}.log`);
  mkdirSync(dataDir, { recursive: true });
  mkdirSync(workspaceDir, { recursive: true });
  mkdirSync(snapshotsDir, { recursive: true });
  const port = await freePort();
  const started = performance.now();
  const launchArgs =
    resolvedLaunch === 'bundle'
      ? [bundleEntry]
      : resolvedLaunch === 'cli'
        ? [join(serverRoot, 'node_modules', 'tsx', 'dist', 'cli.mjs'), join(serverRoot, 'scripts', 'desktop-sidecar.ts')]
        : ['--import', 'tsx', join(serverRoot, 'scripts', 'desktop-sidecar.ts')];
  const child = spawn(process.execPath, launchArgs, {
    cwd: serverRoot,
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
    stdio: ['pipe', 'ignore', 'pipe'],
  });
  let stderr = '';
  child.stderr.on('data', (chunk) => {
    stderr += chunk.toString();
  });
  let ok = false;
  let exited = false;
  child.once('exit', () => {
    exited = true;
  });
  while (performance.now() - started < 20_000) {
    if (await healthCheck(port)) {
      ok = true;
      break;
    }
    if (exited) break;
    await sleep(20);
  }
  const readyMs = Number((performance.now() - started).toFixed(0));
  const rss = ok ? rssMb(child.pid) : 0;
  if (!ok) writeFileSync(logPath, stderr, 'utf8');
  await stopSidecar(child);
  if (!ok) throw new Error(`sidecar 启动失败（${readyMs}ms）：${stderr.slice(-600)}`);
  return { readyMs, rssMb: rss };
}

function median(values) {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)] ?? 0;
}

const root = mkdtempSync(join(tmpdir(), 'mh-bench-sidecar-'));
try {
  const cold = await measureOnce(root, 0);
  const warmRuns = [];
  for (let i = 1; i < options.runs; i += 1) warmRuns.push(await measureOnce(root, i));
  const report = {
    ok: true,
    launch: resolvedLaunch,
    runs: options.runs,
    cold,
    warm: warmRuns.length
      ? {
          medianReadyMs: median(warmRuns.map((item) => item.readyMs)),
          medianRssMb: median(warmRuns.map((item) => item.rssMb)),
          samples: warmRuns,
        }
      : null,
  };
  if (options.json) {
    process.stdout.write(`${JSON.stringify(report)}\n`);
  } else {
    process.stdout.write(
      [
        `sidecar=${serverRoot} launch=${resolvedLaunch}`,
        `cold ready=${cold.readyMs}ms rss=${cold.rssMb}MB`,
        report.warm
          ? `warm median ready=${report.warm.medianReadyMs}ms medianRss=${report.warm.medianRssMb}MB samples=${report.warm.samples
              .map((item) => `${item.readyMs}ms/${item.rssMb}MB`)
              .join(', ')}`
          : 'warm skipped (--runs=1)',
      ].join('\n') + '\n',
    );
  }
} finally {
  rmSync(root, { recursive: true, force: true });
}
