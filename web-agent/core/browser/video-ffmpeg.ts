/**
 * Playwright 自带 ffmpeg 探测：recordVideo 依赖它把帧编码为 webm。
 * 缺失时 Playwright 的 video recorder 可能一直等待，导致 browser_open 挂起，
 * 因此在把 recordVideo 交给 Playwright 之前先显式检查，缺失即给出可操作错误。
 */
import { existsSync, readdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';

function defaultRegistryDir(): string {
  if (process.platform === 'win32') {
    return join(process.env.LOCALAPPDATA ?? join(homedir(), 'AppData', 'Local'), 'ms-playwright');
  }
  if (process.platform === 'darwin') return join(homedir(), 'Library', 'Caches', 'ms-playwright');
  return join(process.env.XDG_CACHE_HOME ?? join(homedir(), '.cache'), 'ms-playwright');
}

function localBrowsersDir(): string {
  let dir = resolve(process.cwd());
  for (let i = 0; i < 8; i++) {
    const candidate = join(dir, 'node_modules', 'playwright-core', '.local-browsers');
    if (existsSync(candidate)) return candidate;
    const parent = resolve(dir, '..');
    if (parent === dir) break;
    dir = parent;
  }
  return join(resolve(process.cwd()), 'node_modules', 'playwright-core', '.local-browsers');
}

function registryDir(): string {
  const env = process.env.PLAYWRIGHT_BROWSERS_PATH;
  if (env === '0') return localBrowsersDir();
  if (env) return resolve(process.env.INIT_CWD || process.cwd(), env);
  return defaultRegistryDir();
}

function ffmpegBinaryNames(): string[] {
  if (process.platform === 'win32') return ['ffmpeg-win64.exe', 'ffmpeg.exe'];
  if (process.platform === 'darwin') return ['ffmpeg-mac'];
  return ['ffmpeg-linux'];
}

/** 返回可用 Playwright ffmpeg 可执行文件路径；未安装返回 undefined。 */
export function discoverPlaywrightFfmpeg(): string | undefined {
  const root = registryDir();
  if (!existsSync(root)) return undefined;
  let dirs: string[];
  try {
    dirs = readdirSync(root, { withFileTypes: true })
      .filter((entry) => entry.isDirectory() && entry.name.startsWith('ffmpeg-'))
      .map((entry) => entry.name)
      .sort()
      .reverse();
  } catch {
    return undefined;
  }
  const names = ffmpegBinaryNames();
  for (const dir of dirs) {
    for (const name of names) {
      const candidate = join(root, dir, name);
      if (existsSync(candidate)) return candidate;
    }
  }
  return undefined;
}
