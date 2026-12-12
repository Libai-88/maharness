/** server/provider-key-probe.ts —— 启动时探测 provider api_key 是否已有密文。 */
import { existsSync, readFileSync } from 'node:fs';
import Database from 'better-sqlite3';
import { SECRET_PREFIX } from './secrets';
import { PURPOSE_SECRET_PREFIX } from '../kernel/secret-box';

/**
 * 判断数据库里是否已经存在加密的 provider key。
 *
 * 失败策略：任何异常都不抛出；只有明确查到 0 行才返回 false，其余情况保守返回 true。
 */
export function hasEncryptedProviderKeys(dbFile: string): boolean {
  if (!existsSync(dbFile)) return false;
  try {
    const db = new Database(dbFile, { readonly: true, fileMustExist: true });
    try {
      const tables = db.prepare(`SELECT name FROM sqlite_master WHERE type='table' AND name='providers'`).all();
      if (!tables.length) return false;
      const hit = db
        .prepare('SELECT 1 AS x FROM providers WHERE api_key LIKE ? OR api_key LIKE ? LIMIT 1')
        .get(`${SECRET_PREFIX}%`, `${PURPOSE_SECRET_PREFIX}%`) as { x?: number } | undefined;
      return !!hit?.x;
    } finally {
      try {
        db.close();
      } catch {
        /* 忽略 */
      }
    }
  } catch (err) {
    console.warn('[store] 只读探测 api_key 密文失败，改用字节扫描兜底:', err instanceof Error ? err.message : String(err));
    try {
      const raw = readFileSync(dbFile, 'latin1');
      return raw.includes('v1:') || raw.includes(PURPOSE_SECRET_PREFIX);
    } catch {
      return true;
    }
  }
}
