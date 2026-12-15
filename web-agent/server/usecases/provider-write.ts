import type { ProviderStore } from '../store/ports';
import { UsecaseError } from './error';

/** upsert 之后回读：写成功但读不到说明存储层异常，直接按 500 暴露。 */
export function readProvider(store: ProviderStore, id: string) {
  const row = store.getProvider(id);
  if (!row) throw new UsecaseError(500, '供应商写入后不可读');
  return row;
}

/** 供应商 id：label 归一化成短横线 slug，后缀 4 位随机避免同名冲突。 */
export function providerId(label: string) {
  const slug =
    label
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 20) || 'provider';
  return `${slug}-${Math.random().toString(36).slice(2, 6)}`;
}
