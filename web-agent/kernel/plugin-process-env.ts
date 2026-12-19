/**
 * kernel/plugin-process-env.ts —— 插件子进程最小环境变量透传（不继承父进程密钥）。
 */

const ENV_ALLOWLIST = new Set([
  'path',
  'pathext',
  'comspec',
  'systemroot',
  'windir',
  'systemdrive',
  'home',
  'userprofile',
  'homedrive',
  'homepage',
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
  'terminfo',
]);

export function buildProcessEnv(
  parentEnv: Record<string, string | undefined> = process.env,
  extra: Record<string, string> = {},
): Record<string, string> {
  const picked: Record<string, string> = {};
  const seen = new Set<string>();
  for (const [key, value] of Object.entries(parentEnv)) {
    if (value === undefined) continue;
    const lower = key.toLowerCase();
    if (!ENV_ALLOWLIST.has(lower) || seen.has(lower)) continue;
    seen.add(lower);
    picked[key] = value;
  }
  return { ...picked, ...extra };
}
