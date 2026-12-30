/**
 * server/plugin-package/permission-diff.ts —— 插件 permissions 拍平与安装前后权限差异对比
 */
export function flattenPermissions(raw: unknown, prefix = ''): string[] {
  if (!raw || typeof raw !== 'object') return typeof raw === 'string' ? [`${prefix}:${raw}`] : [];
  const out: string[] = [];
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    const key = prefix ? `${prefix}.${k}` : k;
    if (Array.isArray(v)) for (const item of v) out.push(`${key}:${String(item)}`);
    else if (v && typeof v === 'object') out.push(...flattenPermissions(v, key));
    else if (v === true) out.push(key);
    else if (v !== false && v !== null && v !== undefined && k !== 'networkAllowlist') out.push(`${key}:${String(v)}`);
  }
  return out.sort();
}
