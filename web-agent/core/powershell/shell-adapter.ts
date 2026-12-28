// core/powershell/shell-adapter.ts —— 跨平台本机 shell 适配与命令预算（对标 VS Code terminal / OpenHands shell）。
// 只检测本机已存在的 shell；不安装、不联网、不启动远程会话。
import { existsSync } from 'node:fs';

export type ShellId = 'powershell' | 'cmd' | 'bash';

export interface ShellAdapter {
  id: ShellId;
  command: string;
  args: (script: string) => string[];
  /** 命令行长度上限（Windows cmd 8191；PowerShell/Unix 用保守预算）。 */
  maxCommandLength: number;
  /** 按平台/配置构造执行包装；cmd 下 UTF-8 由 chcp 尽力保证。 */
  wrap?: (command: string) => string;
}

export interface ShellDetectionInput {
  platform?: NodeJS.Platform;
  env?: NodeJS.ProcessEnv;
  fileExists?: (path: string) => boolean;
  preferred?: ShellId | 'auto';
}

/** 仅在当前平台与显式偏好下返回可用适配器；找不到可执行文件返回 undefined。 */
export function detectShellAdapter(input: ShellDetectionInput = {}): ShellAdapter | undefined {
  const platform = input.platform ?? process.platform;
  const env = input.env ?? process.env;
  const exists = input.fileExists ?? ((path: string) => existsSync(path));
  const preferred = input.preferred ?? 'auto';
  if (platform !== 'win32') {
    if (preferred === 'powershell' || preferred === 'cmd') return undefined;
    return bashAdapter(env.SHELL && exists(env.SHELL) ? env.SHELL : '/bin/bash');
  }
  if (preferred === 'bash') return findBash(env, exists);
  if (preferred === 'cmd') return cmdAdapter(env, exists);
  if (preferred === 'powershell') return powershellAdapter(env, exists);
  return powershellAdapter(env, exists) ?? cmdAdapter(env, exists) ?? findBash(env, exists);
}

function powershellAdapter(env: NodeJS.ProcessEnv, exists: (path: string) => boolean): ShellAdapter | undefined {
  const root = env.SystemRoot ?? env.SYSTEMROOT ?? 'C:\\Windows';
  const pwsh = 'C:\\Program Files\\PowerShell\\7\\pwsh.exe';
  const command = exists(pwsh) ? pwsh : `${root}\\System32\\WindowsPowerShell\\v1.0\\powershell.exe`;
  if (!exists(command)) return undefined;
  return {
    id: 'powershell',
    command,
    args: (script) => ['-NoProfile', '-NonInteractive', '-Command', script],
    maxCommandLength: 32_000,
  };
}

function cmdAdapter(env: NodeJS.ProcessEnv, exists: (path: string) => boolean): ShellAdapter | undefined {
  const root = env.SystemRoot ?? env.SYSTEMROOT ?? 'C:\\Windows';
  const command = `${root}\\System32\\cmd.exe`;
  if (!exists(command)) return undefined;
  return {
    id: 'cmd',
    command,
    args: (script) => ['/d', '/s', '/c', script],
    maxCommandLength: 8191,
    wrap: (command) => `chcp 65001>nul & ${command}`,
  };
}

function findBash(env: NodeJS.ProcessEnv, exists: (path: string) => boolean): ShellAdapter | undefined {
  const candidates = [
    env.MAHARNESS_BASH_PATH,
    'C:\\Program Files\\Git\\bin\\bash.exe',
    'C:\\Program Files\\Git\\usr\\bin\\bash.exe',
    'C:\\Windows\\System32\\bash.exe',
  ].filter((candidate): candidate is string => !!candidate);
  const found = candidates.find((candidate) => exists(candidate));
  return found ? bashAdapter(found) : undefined;
}

function bashAdapter(command: string): ShellAdapter {
  return {
    id: 'bash',
    command,
    args: (script) => ['-lc', script],
    maxCommandLength: 32_000,
  };
}

export interface CommandBudgetCheck {
  ok: boolean;
  code?: 'COMMAND_TOO_LONG';
  length: number;
  limit: number;
  message?: string;
}

/** 命令长度预算：超限在执行前拒绝并给出上限提示，不截断命令以免语义变化。 */
export function checkCommandBudget(command: string, adapter: ShellAdapter, configuredLimit?: number): CommandBudgetCheck {
  const limit = Math.max(256, Math.min(adapter.maxCommandLength, configuredLimit ?? adapter.maxCommandLength));
  const length = Buffer.byteLength(command, 'utf8');
  if (length <= limit) return { ok: true, length, limit };
  return {
    ok: false,
    code: 'COMMAND_TOO_LONG',
    length,
    limit,
    message: `命令过长（${length} 字节 > 上限 ${limit}）；请拆分命令或写入脚本文件执行`,
  };
}

export function resolveShellExec(
  command: string,
  shell: ShellId | 'auto',
): { command: string; args: string[]; adapter: ShellAdapter } | undefined {
  const adapter = detectShellAdapter({ preferred: shell });
  if (!adapter) return undefined;
  const powershell = adapter.id === 'powershell';
  const script = powershell
    ? `[Console]::OutputEncoding=[System.Text.Encoding]::UTF8; $ErrorActionPreference='Continue'; ${command}`
    : (adapter.wrap?.(command) ?? command);
  const defaultAdapter = powershell ? (adapter ?? detectShellAdapter({ preferred: 'powershell' })) : adapter;
  return { command: adapter.command, args: defaultAdapter.args(script), adapter };
}

export function resolveShellPolicy(
  command: string,
  requestedShell: ShellId | 'auto',
  configuredLimit?: number,
): { ok: true; adapter: ShellAdapter } | { ok: false; error: string; errorCode?: 'COMMAND_TOO_LONG' } {
  const adapter = detectShellAdapter({ preferred: requestedShell });
  if (!adapter) return { ok: false, error: `未找到可用的本机 shell：${requestedShell}` };
  const budget = checkCommandBudget(command, adapter, configuredLimit);
  if (!budget.ok) return { ok: false, error: budget.message ?? '命令过长', ...(budget.code ? { errorCode: budget.code } : {}) };
  return { ok: true, adapter };
}

/** 输出字符预算：保留头尾并明确标注被截断的字符数。 */
export function clampOutputBudget(text: string, maxChars: number): { text: string; truncated: boolean; omittedChars: number } {
  if (text.length <= maxChars) return { text, truncated: false, omittedChars: 0 };
  const keepHead = Math.max(0, Math.floor(maxChars * 0.7));
  const keepTail = Math.max(0, maxChars - keepHead);
  const omittedChars = text.length - keepHead - keepTail;
  const marker = `\n…[输出预算截断：省略 ${omittedChars} 字符]…\n`;
  return { text: `${text.slice(0, keepHead)}${marker}${keepTail > 0 ? text.slice(-keepTail) : ''}`, truncated: true, omittedChars };
}
