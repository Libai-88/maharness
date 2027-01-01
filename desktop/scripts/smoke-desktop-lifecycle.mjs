/**
 * scripts/smoke-desktop-lifecycle.mjs —— 桌面端托盘休眠/恢复真实可执行文件冒烟。
 *
 * 流程：启动桌面端 → 主界面加载完成 → 校验 sidecar 健康 → 向主窗口发送 WM_CLOSE（触发
 * CloseRequested 隐藏到托盘并 suspend 回收 Node）→ 校验 trace 的 suspend 标记与 sidecar 退出 →
 * 再次启动同 exe（single-instance 回调调用与托盘点击相同的 show_main_window）→ 校验 resume 标记、
 * 新 sidecar pid/端口健康、主界面重新加载与窗口重新可见 → 回收进程树。
 *
 * 限制：不模拟鼠标点击托盘图标，但恢复入口与托盘点击共享 show_main_window；窗口可见性用 Win32 查询。
 */
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const args = process.argv.slice(2);
const exeArg = args.find((arg) => arg.startsWith('--exe='))?.slice(6);
const desktopRoot = resolve(import.meta.dirname, '..');

function findBuiltExe() {
  const portableRoot = join(desktopRoot, 'dist-portable');
  if (existsSync(portableRoot)) {
    for (const name of readdirSync(portableRoot).sort().reverse()) {
      if (!name.endsWith('-win-x64')) continue;
      const candidate = join(portableRoot, name, 'maharness-desktop.exe');
      if (existsSync(candidate)) return candidate;
    }
  }
  return join(desktopRoot, 'src-tauri', 'target', 'release', 'maharness-desktop.exe');
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function readLines(path) {
  try {
    return readFileSync(path, 'utf8').split(/\r?\n/).filter(Boolean);
  } catch {
    return [];
  }
}

async function waitLine(path, predicate, fromIndex, timeoutMs, label) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const lines = readLines(path);
    for (let i = fromIndex; i < lines.length; i += 1) {
      if (predicate(lines[i])) return { line: lines[i], index: i };
    }
    await sleep(30);
  }
  const tail = readLines(path).slice(-20).join('\n');
  throw new Error(`等待 ${label} 超时（${timeoutMs}ms）\n${tail}`);
}

function isAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

async function waitDead(pid, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (!isAlive(pid)) return true;
    await sleep(40);
  }
  return !isAlive(pid);
}

function killTree(pid) {
  try {
    execFileSync('taskkill', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore' });
  } catch {
    /* 已退出 */
  }
}

function win32Action(pid, action) {
  const script = `
$code = @'
using System;
using System.Runtime.InteropServices;
using System.Text;
public static class MhWin {
  public delegate bool EnumProc(IntPtr h, IntPtr l);
  [DllImport("user32.dll")] static extern bool EnumWindows(EnumProc cb, IntPtr l);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] static extern int GetWindowText(IntPtr h, StringBuilder sb, int max);
  [DllImport("user32.dll")] static extern bool PostMessage(IntPtr h, uint msg, IntPtr w, IntPtr l);
  static IntPtr Find(uint target) {
    IntPtr found = IntPtr.Zero;
    EnumWindows((h, l) => {
      uint pid; GetWindowThreadProcessId(h, out pid);
      if (pid == target) {
        var sb = new StringBuilder(256); GetWindowText(h, sb, 256);
        if (sb.ToString().IndexOf("maharness", StringComparison.OrdinalIgnoreCase) >= 0) { found = h; return false; }
      }
      return true;
    }, IntPtr.Zero);
    return found;
  }
  public static int CloseMain(uint pid) { var h = Find(pid); if (h == IntPtr.Zero) return 0; return PostMessage(h, 0x0010, IntPtr.Zero, IntPtr.Zero) ? 1 : -1; }
  public static int Visible(uint pid) { var h = Find(pid); return (h != IntPtr.Zero && IsWindowVisible(h)) ? 1 : 0; }
}
'@
Add-Type -TypeDefinition $code
if ('${action}' -eq 'close') { [MhWin]::CloseMain(${pid}) } else { [MhWin]::Visible(${pid}) }
`;
  const out = execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], {
    encoding: 'utf8',
  });
  return Number(out.trim());
}

async function checkHealth(url) {
  try {
    const response = await fetch(`${url}/api/health`, { signal: AbortSignal.timeout(1500) });
    return response.status === 200 && (await response.text()).includes('"ok":true');
  } catch {
    return false;
  }
}

function extractPort(line) {
  const match = /http:\/\/127\.0\.0\.1:(\d+)/.exec(line);
  return match ? Number(match[1]) : 0;
}

function extractPid(line) {
  const match = /sidecar: spawned pid=(\d+)/.exec(line);
  return match ? Number(match[1]) : 0;
}

async function main() {
  const exe = resolve(exeArg || findBuiltExe());
  if (!existsSync(exe)) throw new Error(`找不到桌面端可执行文件：${exe}`);
  const root = mkdtempSync(join(tmpdir(), 'mh-desktop-lifecycle-'));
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
  delete env.MAHARNESS_DESKTOP_SERIAL_START;
  const app = spawn(exe, [], { env, stdio: 'ignore' });
  let sidecarPid = 0;
  let resumedPid = 0;
  try {
    const firstPage = await waitLine(
      tracePath,
      (line) => /page: finished url=http:\/\/127\.0\.0\.1:\d+/.test(line),
      0,
      30_000,
      '主界面首次加载',
    );
    const firstPort = extractPort(firstPage.line);
    const firstSpawn = await waitLine(tracePath, (line) => /sidecar: spawned pid=\d+/.test(line), 0, 3_000, 'sidecar pid');
    sidecarPid = extractPid(firstSpawn.line);
    if (!(await checkHealth(`http://127.0.0.1:${firstPort}`))) throw new Error('首次 sidecar 健康检查失败');
    if (win32Action(app.pid, 'visible') !== 1) throw new Error('首次启动后主窗口不可见');

    const beforeClose = readLines(tracePath).length;
    if (win32Action(app.pid, 'close') !== 1) throw new Error('发送 WM_CLOSE 失败');
    await waitLine(tracePath, (line) => line.includes('suspend: to tray'), beforeClose, 5_000, 'suspend 标记');
    if (!(await waitDead(sidecarPid, 6_000))) throw new Error(`suspend 后 sidecar 未退出 pid=${sidecarPid}`);
    if (app.exitCode !== null) throw new Error('关闭窗口后桌面进程不应退出（应驻留托盘）');
    if (await checkHealth(`http://127.0.0.1:${firstPort}`)) throw new Error('suspend 后旧端口仍可访问');
    if (win32Action(app.pid, 'visible') !== 0) throw new Error('suspend 后主窗口应隐藏');

    const beforeResume = readLines(tracePath).length;
    const second = spawn(exe, [], { env, stdio: 'ignore' });
    await waitLine(tracePath, (line) => line.includes('resume: show_main_window'), beforeResume, 8_000, 'resume 标记');
    const resumeSpawn = await waitLine(tracePath, (line) => /sidecar: spawned pid=\d+/.test(line), beforeResume, 8_000, '恢复 sidecar pid');
    resumedPid = extractPid(resumeSpawn.line);
    if (!resumedPid || resumedPid === sidecarPid) throw new Error('恢复后 sidecar pid 应不同');
    const resumeReady = await waitLine(
      tracePath,
      (line) => line.includes('sidecar: ready at http://127.0.0.1:'),
      beforeResume,
      15_000,
      '恢复 sidecar ready',
    );
    const resumePort = extractPort(resumeReady.line);
    if (!(await checkHealth(`http://127.0.0.1:${resumePort}`))) throw new Error('恢复后 sidecar 健康检查失败');
    await waitLine(
      tracePath,
      (line) => /page: finished url=http:\/\/127\.0\.0\.1:\d+/.test(line),
      beforeResume,
      15_000,
      '恢复后主界面加载',
    );
    if (win32Action(app.pid, 'visible') !== 1) throw new Error('恢复后主窗口应重新可见');
    if (second.exitCode === null) killTree(second.pid);
    console.log(
      JSON.stringify({
        ok: true,
        firstLaunch: { port: firstPort, sidecarPid },
        suspend: { sidecarExited: true, windowHidden: true },
        resume: { port: resumePort, sidecarPid: resumedPid, windowVisible: true },
      }),
    );
  } finally {
    if (app.exitCode === null) killTree(app.pid);
    if (resumedPid) await waitDead(resumedPid, 3000);
    await sleep(150);
    try {
      rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 150 });
    } catch {
      /* 临时目录残留不掩盖测试结果 */
    }
  }
}

await main();
