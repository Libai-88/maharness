// core/subagent/external/local-engine-process.ts —— 本地引擎子进程通用工具（单机边界内）。
import { spawn, type ChildProcess } from 'node:child_process';

const MAX_OUTPUT = 256 * 1024;
const ENV_KEYS = ['PATH', 'Path', 'PATHEXT', 'SystemRoot', 'COMSPEC', 'TEMP', 'TMP', 'HOME', 'USERPROFILE', 'LANG', 'LC_ALL'];

export function sanitizedEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const key of ENV_KEYS) {
    if (process.env[key] !== undefined) env[key] = process.env[key];
  }
  return env;
}

/** 结束整个本地子进程树：POSIX 用进程组，Windows 走 taskkill（仅本机，不涉及远端）。 */
export function terminate(child: ChildProcess): void {
  if (!child.pid) return;
  if (process.platform === 'win32') {
    spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
    return;
  }
  try {
    process.kill(-child.pid, 'SIGKILL');
  } catch {
    child.kill('SIGKILL');
  }
}

export function boundedAppend(current: string, chunk: Buffer, maxLength = MAX_OUTPUT): string {
  if (current.length >= maxLength) return current;
  return (current + chunk.toString('utf8')).slice(0, maxLength);
}
