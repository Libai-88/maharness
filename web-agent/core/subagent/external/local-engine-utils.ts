// core/subagent/external/local-engine-utils.ts —— 本地引擎数值归一化、命令探测与限流识别。
import { accessSync, constants, statSync } from 'node:fs';
import { delimiter, extname, isAbsolute, join } from 'node:path';

export function clampEngineInt(value: unknown, fallback: number, min: number, max: number): number {
  const numeric = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(numeric)) return fallback;
  return Math.max(min, Math.min(max, Math.floor(numeric)));
}

function candidatePaths(base: string): string[] {
  if (process.platform !== 'win32' || extname(base)) return [base];
  const extensions = (process.env.PATHEXT ?? '.COM;.EXE;.BAT;.CMD').split(';').filter(Boolean);
  const expanded = extensions.flatMap((ext) => [`${base}${ext.toLowerCase()}`, `${base}${ext.toUpperCase()}`]);
  return [base, ...expanded];
}

function isExecutableFile(file: string): boolean {
  try {
    if (!statSync(file).isFile()) return false;
    if (process.platform !== 'win32') accessSync(file, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

/** 解析本机可执行文件路径：支持绝对/相对路径与 PATH 查找，不执行目标程序。 */
export function resolveLocalExecutable(command: string): string | undefined {
  const trimmed = command.trim();
  if (!trimmed || trimmed.includes('\0')) return undefined;
  const direct = trimmed.includes('/') || trimmed.includes('\\') || isAbsolute(trimmed);
  const bases = direct
    ? [trimmed]
    : (process.env.PATH ?? '')
        .split(delimiter)
        .filter(Boolean)
        .map((dir) => join(dir, trimmed));
  for (const base of bases) {
    for (const candidate of candidatePaths(base)) {
      if (isExecutableFile(candidate)) return candidate;
    }
  }
  return undefined;
}

/** 从错误文本中解析 Retry-After / retry after Ns 建议（毫秒，夹在 0–10 分钟内）。 */
export function parseRetryAfterMs(text: string): number | undefined {
  const match = /retry[- ]after\s*[:=]?\s*(\d+(?:\.\d+)?)\s*(ms|s|sec|seconds|m|min)?/i.exec(text);
  if (!match) return undefined;
  const value = Number(match[1]);
  if (!Number.isFinite(value) || value < 0) return undefined;
  const unit = (match[2] ?? 's').toLowerCase();
  const multiplier = unit === 'ms' ? 1 : unit === 'm' || unit === 'min' ? 60_000 : 1000;
  return Math.min(600_000, Math.round(value * multiplier));
}

/** 退出码非零时区分普通失败与限流；限流会触发调度器冷却。 */
export function classifyNonzeroExit(stdout: string, stderr: string): { failure: 'nonzero_exit' | 'rate_limited'; retryAfterMs?: number } {
  const text = `${stderr}\n${stdout}`;
  if (!/\b429\b|rate[\s_-]?limit|too many requests|quota exceeded/i.test(text)) {
    return { failure: 'nonzero_exit' };
  }
  const retryAfterMs = parseRetryAfterMs(text);
  return retryAfterMs === undefined ? { failure: 'rate_limited' } : { failure: 'rate_limited', retryAfterMs };
}
