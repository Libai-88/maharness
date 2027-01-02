/** contracts/tool-name-match.ts —— 工具名/能力别名的宽松匹配纯函数（kernel、core 与离线测试共用）。 */

export function looseToolName(name: string): string {
  return String(name ?? '')
    .toLowerCase()
    .replace(/[^a-z0-9\u4e00-\u9fa5]/g, '');
}

/** 精确名优先；找不到时按大小写/分隔符归一化做唯一匹配。 */
export function resolveUniqueByName<T extends { name: string }>(list: T[], rawName: string): T | undefined {
  const direct = list.find((item) => item.name === rawName);
  if (direct) return direct;
  const target = looseToolName(rawName);
  if (!target) return undefined;
  const matches = list.filter((item) => looseToolName(item.name) === target);
  return matches.length === 1 ? matches[0] : undefined;
}

function sharedBigrams(a: string, b: string): number {
  let hits = 0;
  for (let i = 0; i < a.length - 1; i++) if (b.includes(a.slice(i, i + 2))) hits++;
  return hits >= 2 ? 1 : 0;
}

/** 给模型/用户的可操作近似名建议（最多 limit 个）。 */
export function closestNames(list: { name: string }[], rawName: string, limit = 4): string[] {
  const target = looseToolName(rawName);
  if (!target) return [];
  return list
    .map((item) => {
      const candidate = looseToolName(item.name);
      const hit = candidate.includes(target) || target.includes(candidate) ? 2 : sharedBigrams(candidate, target);
      return { name: item.name, hit };
    })
    .filter((item) => item.hit > 0)
    .sort((a, b) => b.hit - a.hit || a.name.localeCompare(b.name))
    .slice(0, limit)
    .map((item) => item.name);
}

/** 能力 key/name/alias 的宽松唯一匹配（供 manage_tools 复用）。 */
export function resolveCapabilityByAlias<T extends { key: string; descriptor: { name: string; aliases?: string[] } }>(
  items: T[],
  rawName: string,
): T | undefined {
  const direct = items.find((item) => item.key === rawName);
  if (direct) return direct;
  const target = looseToolName(rawName);
  if (!target) return undefined;
  const matches = items.filter((item) =>
    [item.key, item.descriptor.name, ...(item.descriptor.aliases ?? [])].some((alias) => looseToolName(alias) === target),
  );
  return matches.length === 1 ? matches[0] : undefined;
}

/** 统一“工具/能力不存在”可操作错误（带近似名建议）。 */
export function unknownNameMessage(items: { name: string }[], raw: string, prefix: string): string {
  const hints = closestNames(items, raw, 5);
  return `${prefix}「${raw}」不存在或未授权${hints.length ? `；你是不是想用: ${hints.join('、')}` : ''}`;
}

/** 把 manifest 能力索引合并进工具 discovery（仅发现提示；不改变执行权限）。 */
export function enrichDiscoveryMetadata(
  prev: { keywords?: string[]; pluginId?: string; pluginVersion?: string; capabilities?: unknown[] },
  pluginId: string,
  pluginVersion: string,
  descriptors: { name: string; aliases?: string[] }[],
) {
  const keywords = [...new Set([...(prev.keywords ?? []), ...descriptors.flatMap((item) => [item.name, ...(item.aliases ?? [])])])].filter(
    Boolean,
  );
  return {
    ...prev,
    pluginId: prev.pluginId ?? pluginId,
    pluginVersion: prev.pluginVersion ?? pluginVersion,
    ...(keywords.length ? { keywords } : {}),
    ...(descriptors.length && !prev.capabilities?.length ? { capabilities: descriptors } : {}),
  };
}

/** 中文/英文混合搜索词：原词 + 中文二元切片，避免弱模型整句搜索零命中。 */
export function toolSearchWords(query: string): string[] {
  const words = query
    .toLowerCase()
    .split(/[\s，、,;；]+/)
    .filter(Boolean);
  const extra = new Set<string>();
  for (const word of words) {
    if (!/\p{Script=Han}/u.test(word)) continue;
    for (let i = 0; i < word.length - 1; i++) extra.add(word.slice(i, i + 2));
  }
  return [...new Set([...words, ...extra])];
}
