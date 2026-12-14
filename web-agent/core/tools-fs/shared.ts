import { statSync, readFileSync, existsSync, rmSync, openSync, readSync, closeSync, writeFileSync, renameSync } from 'node:fs';
import { createHash, randomUUID } from 'node:crypto';
import type { CacheLike, ToolContext, ToolResult, TraceLike } from '../../kernel/plugin-api';

export const TOOLS_FS_CACHE_VER = 'v5';
export const MAX_READ_CHARS = 100_000;
export const DEFAULT_READ_LINES = 2000;
export const MAX_EDIT_BYTES = 2_000_000;

export function fileVersion(file: string): string | null {
  return existsSync(file) ? createHash('sha256').update(readFileSync(file)).digest('hex') : null;
}

export function versionConflict(file: string, expected: string | null | undefined): ToolResult | undefined {
  if (expected === undefined) return;
  const actual = fileVersion(file);
  if (actual !== expected)
    return {
      ok: false,
      error: '文件版本已变化，请重新读取后编辑',
      failure: { code: 'FILE_VERSION_CONFLICT', retryable: false, outcome: 'not_started' },
      data: { expectedVersion: expected, actualVersion: actual },
    };
}

export function invalidateFileCaches(tctx: ToolContext): void {
  tctx.cache.l2DeleteNamespace('list_dir');
  tctx.cache.l2DeleteNamespace('read_file');
  tctx.cache.l2DeleteNamespace('glob');
  tctx.cache.l2DeleteNamespace('grep');
  (tctx.cache as { l1InvalidateSession?: (s?: string) => void }).l1InvalidateSession?.(tctx.sessionId);
}

export function cachedRead(
  cache: CacheLike,
  trace: TraceLike,
  traceId: string,
  turn: number,
  key: string,
  load: () => unknown,
  tenantId?: string,
): unknown {
  const hit = cache.l2Get(key);
  if (hit.hit) {
    const meta = hit.meta;
    trace.startStep({ traceId, turn, type: 'cache_hit', name: 'L2', cacheLayer: 'L2', cacheKey: key }).finish({
      outputSummary: meta
        ? `L2 ${meta.namespace} 缓存命中（剩余 ${Math.ceil(meta.ttlRemainingMs / 60_000)} 分钟，第 ${meta.hits} 次）`
        : '工具结果缓存命中',
    });
    return hit.value;
  }
  const value = load();
  cache.l2Set(key, value, undefined, tenantId);
  return value;
}

export function startsWithBom(file: string): boolean {
  let fd: number | undefined;
  try {
    fd = openSync(file, 'r');
    const buf = Buffer.alloc(3);
    const n = readSync(fd, buf, 0, 3, 0);
    return n === 3 && buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf;
  } catch {
    return false;
  } finally {
    if (fd !== undefined)
      try {
        closeSync(fd);
      } catch {
        /* 忽略 */
      }
  }
}

/** 原子写：tmp + rename（Windows 上 rename 目标已存在会 EEXIST，先移除） */
export function atomicWrite(file: string, content: string): void {
  const tmp = `${file}.maharness.${randomUUID()}.tmp`;
  writeFileSync(tmp, content, 'utf8');
  try {
    renameSync(tmp, file);
  } catch (err) {
    try {
      rmSync(tmp, { force: true });
    } catch {
      /* Preserve the original write error. */
    }
    throw err;
  }
}

export function fileSize(file: string): number {
  return existsSync(file) ? statSync(file).size : 0;
}

