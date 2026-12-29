import type { SandboxEnvMode } from './types';

/** 系统必需环境变量白名单（小写键），与 MCP stdio ENV_ALLOWLIST 对齐。 */
export const SYSTEM_ENV_ALLOWLIST: ReadonlySet<string> = new Set([
  'path',
  'pathext',
  'comspec',
  'systemroot',
  'windir',
  'systemdrive',
  'home',
  'userprofile',
  'homedrive',
  'temp',
  'tmp',
  'appdata',
  'localappdata',
  'allusersprofile',
  'programdata',
  'programfiles',
  'programfiles(x86)',
  'programw6432',
  'lang',
  'lc_all',
  'tz',
  'term',
]);

const SENSITIVE_EXACT = new Set([
  'key',
  'token',
  'secret',
  'password',
  'credential',
  'credentials',
  'cookie',
]);
const SENSITIVE_SUFFIXES = [
  '_key',
  '_api_key',
  '_token',
  '_secret',
  '_password',
  '_credential',
  '_credentials',
  '_private_key',
  '_access_key',
  '_auth_token',
];

export function isSensitiveEnvKey(key: string, allowKeys?: ReadonlySet<string>): boolean {
  const lower = key.toLowerCase();
  if (allowKeys?.has(lower)) return false;
  if (SENSITIVE_EXACT.has(lower)) return true;
  if (SENSITIVE_SUFFIXES.some((s) => lower.endsWith(s))) return true;
  return lower.includes('api_key') || lower.includes('private_key');
}

export interface SanitizeEnvInput {
  base?: Record<string, string | undefined>;
  overrides?: Record<string, string>;
  mode?: SandboxEnvMode;
  allowlist?: string[];
  allowSecretEnv?: boolean;
}

/**
 * 构造沙箱子进程环境：
 *  - mode 默认 'scrub-secrets'：保留非密环境变量以保证日常工具兼容，100% 剥离密钥类变量；
 *  - 'strict-allowlist'：仅透传 SYSTEM_ENV_ALLOWLIST + envAllowlist + overrides；
 *  - allowSecretEnv=true（须上层显式批准）或 envAllowlist 精确点名的键可放行对应密钥。
 */
export function sanitizeEnvForSandbox(input: SanitizeEnvInput): Record<string, string> {
  const base = input.base ?? (process.env as Record<string, string | undefined>);
  const mode = input.mode ?? 'scrub-secrets';
  const explicitAllow = new Set((input.allowlist ?? []).map((k) => k.toLowerCase()));
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(base)) {
    if (value === undefined || !key || key.includes('=')) continue;
    const lower = key.toLowerCase();
    if (mode === 'strict-allowlist' && !SYSTEM_ENV_ALLOWLIST.has(lower) && !explicitAllow.has(lower)) continue;
    if (!input.allowSecretEnv && isSensitiveEnvKey(key, explicitAllow)) continue;
    out[key] = value;
  }
  for (const [key, value] of Object.entries(input.overrides ?? {})) {
    if (!key || key.includes('=')) continue;
    if (!input.allowSecretEnv && isSensitiveEnvKey(key, explicitAllow)) continue;
    out[key] = String(value);
  }
  return out;
}
