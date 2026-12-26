import { createHash } from 'node:crypto';
import { existsSync, lstatSync, readFileSync } from 'node:fs';
import { dirname, isAbsolute, relative, resolve, sep } from 'node:path';

const FORBIDDEN_PARTS = new Set(['.git', 'data', 'node_modules', '.env', '.npmrc', '.netrc', 'secret.key', 'config.json']);

/** 与框架改动隔离一致：凭据、生产数据与依赖目录不进入外部代理工作副本。 */
export function forbiddenExternalPath(path: string): boolean {
  return path
    .split(/[\\/]/)
    .some((part) => FORBIDDEN_PARTS.has(part.toLowerCase()) || /^\.env\./i.test(part) || /\.(pem|key|p12|pfx)$/i.test(part));
}

export function sha256(content: Buffer | string): string {
  return createHash('sha256').update(content).digest('hex');
}

/** 普通文件返回内容 hash；不存在、目录或符号链接返回 null。 */
export function hashFile(file: string): string | null {
  if (!existsSync(file)) return null;
  const info = lstatSync(file);
  if (info.isSymbolicLink() || !info.isFile()) return null;
  return sha256(readFileSync(file));
}

/** 路径必须落在 root 内、非受限路径且沿途无符号链接。 */
export function safeExternalPath(root: string, path: string): string {
  const base = resolve(root);
  const absolute = resolve(base, path);
  const rel = relative(base, absolute);
  if (!rel || isAbsolute(rel) || rel === '..' || rel.startsWith(`..${sep}`) || forbiddenExternalPath(rel)) {
    throw new Error(`不允许的外部代理路径：${path}`);
  }
  let cursor = absolute;
  while (cursor !== base) {
    if (existsSync(cursor) && lstatSync(cursor).isSymbolicLink()) throw new Error(`不允许外部代理修改符号链接：${path}`);
    cursor = dirname(cursor);
  }
  return absolute;
}

export function isPlainFile(file: string): boolean {
  if (!existsSync(file)) return false;
  const info = lstatSync(file);
  return info.isFile() && !info.isSymbolicLink();
}
