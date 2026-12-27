/** 工作台记录合并：按 updatedAt 合并同一 ID，并尊重墓碑删除。 */
export type Mergeable = { id: string; updatedAt: number; _s?: unknown };

export function mergeList<T extends Mergeable>(local: T[], remote: T[], tomb: Record<string, number>) {
  const lReal = local.some((x) => !x._s),
    rReal = remote.some((x) => !x._s);
  const left = local.filter((x) => !rReal || (lReal && !x._s));
  const right = remote.filter((x) => !lReal || (rReal && !x._s));
  const map = new Map(left.map((x) => [x.id, x]));
  for (const record of right) if ((map.get(record.id)?.updatedAt ?? 0) < record.updatedAt) map.set(record.id, record);
  return [...map.values()].filter((record) => {
    if (tomb[record.id] && tomb[record.id] >= (Number(record.updatedAt) || 0)) return false;
    delete tomb[record.id];
    return true;
  });
}
