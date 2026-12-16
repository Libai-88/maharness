import { existsSync, readdirSync, statSync } from 'node:fs';
import { relative, resolve } from 'node:path';
import { isReadDeniedFor, matchesGlob, readTextSmart, resolveToolPath } from './sdk';
import type { ToolContext, ToolResult } from '../../kernel/plugin-api';
import { buildReadResult, readResult } from './read-result';
import { grepFiles, directoryFingerprint, fileFingerprint, sliceLines, treeFingerprint } from './fssearch';
import { DEFAULT_READ_LINES, MAX_READ_CHARS, TOOLS_FS_CACHE_VER, cachedRead, fileVersion } from './shared';
import { searchWithRipgrep } from './ripgrep';
import { missingPathMessage } from './path-hints';

export async function listDirHandler(args: { path?: string }, tctx: ToolContext, projectRoot: string): Promise<ToolResult> {
  const dir = resolveToolPath(tctx, args.path ?? '.');
  if (isReadDeniedFor(tctx, dir, tctx.sandboxRoot, projectRoot))
    return { ok: false, error: '该目录不可读取', failure: { code: 'TOOL_PERMISSION', retryable: false, outcome: 'not_started' } };
  if (!existsSync(dir)) return { ok: false, error: missingPathMessage('目录', dir, tctx.sandboxRoot) };
  const st = statSync(dir);
  if (!st.isDirectory()) return { ok: false, error: '目标不是目录' };
  const key = tctx.cache.makeKey(['list_dir', TOOLS_FS_CACHE_VER, dir.toLowerCase(), directoryFingerprint(dir)], {
    tenantId: tctx.tenantId,
  });
  const result = cachedRead(
    tctx.cache,
    tctx.trace,
    tctx.traceId ?? '',
    tctx.turn,
    key,
    () => {
      return readdirSync(dir, { withFileTypes: true })
        .filter((e) => !isReadDeniedFor(tctx, resolve(dir, e.name), tctx.sandboxRoot, projectRoot))
        .map((e) => {
          const full = resolve(dir, e.name);
          let info: { type: string; size?: number; mtime?: number };
          try {
            const s = statSync(full);
            info = { type: e.isDirectory() ? 'dir' : 'file', size: s.size, mtime: s.mtimeMs };
          } catch {
            info = { type: e.isDirectory() ? 'dir' : 'file' };
          }
          return { name: e.name, ...info };
        })
        .sort((a, b) => (a.type === b.type ? a.name.localeCompare(b.name) : a.type === 'dir' ? -1 : 1));
    },
    tctx.tenantId,
  );
  return { ok: true, data: { path: relative(tctx.sandboxRoot, dir) || '.', entries: result } };
}

export async function readFileHandler(
  args: { path?: string; offset?: number; limit?: number; lineNumbers?: boolean; review?: boolean },
  tctx: ToolContext,
  projectRoot: string,
): Promise<ToolResult> {
  const file = resolveToolPath(tctx, args.path ?? '');
  if (isReadDeniedFor(tctx, file, tctx.sandboxRoot, projectRoot)) {
    return { ok: false, error: `拒绝读取: ${relative(tctx.sandboxRoot, file)}（密钥与环境配置 .env、内部数据 data/ 不可读）` };
  }
  if (!existsSync(file)) return { ok: false, error: missingPathMessage('文件', file, tctx.sandboxRoot) };
  const st = statSync(file);
  if (!st.isFile()) return { ok: false, error: '目标不是文件' };
  const offset = Math.max(1, Math.floor(Number(args.offset) || 1));
  const limit = Math.min(20_000, Math.max(1, Math.floor(Number(args.limit) || DEFAULT_READ_LINES)));
  const lineNumbers = args.lineNumbers === true;
  const fingerprint = fileFingerprint(file, 2_000_000);
  const key =
    fingerprint === undefined
      ? ''
      : tctx.cache.makeKey(
          ['read_file', TOOLS_FS_CACHE_VER, file.toLowerCase(), fingerprint, String(offset), String(limit), lineNumbers ? 'n' : ''],
          { tenantId: tctx.tenantId },
        );
  const hit = key ? tctx.cache.l2Get(key) : { hit: false };
  if (hit.hit) {
    tctx.trace
      .startStep({ traceId: tctx.traceId ?? '', turn: tctx.turn, type: 'cache_hit', name: 'L2', cacheLayer: 'L2', cacheKey: key })
      .finish({ outputSummary: '文件读取缓存命中' });
    return readResult(hit.value as Parameters<typeof readResult>[0], args.review === true);
  }
  const r = readTextSmart(file);
  if (r.isBinary) return { ok: false, error: `二进制文件（${st.size} 字节），read_file 不支持；请使用已授权的文档或图片读取能力` };
  const s = sliceLines(r.text, offset, limit, MAX_READ_CHARS);
  const result = buildReadResult(file, tctx.sandboxRoot, st.size, fileVersion(file) ?? '', r.encoding, s, lineNumbers);
  if (key) tctx.cache.l2Set(key, result, undefined, tctx.tenantId);
  return readResult(result, args.review === true);
}

function globData(snapshot: ReturnType<typeof treeFingerprint>, limit: number, rootAbs: string, sandboxRoot: string) {
  const sorted = [...snapshot.hits].sort((a, b) => a.rel.localeCompare(b.rel));
  return {
    matches: sorted.slice(0, limit).map((h) => ({ path: h.rel, size: h.size, mtime: Math.round(h.mtimeMs) })),
    total: sorted.length,
    truncated: !snapshot.complete || sorted.length > limit,
    root: relative(sandboxRoot, rootAbs) || '.',
  };
}

export async function globHandler(
  args: { pattern?: string; path?: string; limit?: number },
  tctx: ToolContext,
  projectRoot: string,
): Promise<ToolResult> {
  const pattern = String(args.pattern ?? '').trim();
  if (!pattern) return { ok: false, error: 'pattern 不能为空' };
  const rootAbs = resolveToolPath(tctx, args.path ?? '.');
  if (isReadDeniedFor(tctx, rootAbs, tctx.sandboxRoot, projectRoot))
    return { ok: false, error: '该目录不可读取', failure: { code: 'TOOL_PERMISSION', retryable: false, outcome: 'not_started' } };
  if (!existsSync(rootAbs)) return { ok: false, error: missingPathMessage('目录', rootAbs, tctx.sandboxRoot) };
  const limit = Math.min(500, Math.max(1, Math.floor(Number(args.limit) || 200)));
  const snapshot = treeFingerprint(rootAbs, {
    accept: (rel) => !isReadDeniedFor(tctx, resolve(rootAbs, rel), tctx.sandboxRoot, projectRoot) && matchesGlob(rel, pattern),
    maxFiles: 20_000,
    maxMs: 8_000,
  });
  const key = snapshot.complete
    ? tctx.cache.makeKey(['glob', TOOLS_FS_CACHE_VER, rootAbs.toLowerCase(), pattern, String(limit), snapshot.fingerprint], {
        tenantId: tctx.tenantId,
      })
    : '';
  const data = key
    ? cachedRead(
        tctx.cache,
        tctx.trace,
        tctx.traceId ?? '',
        tctx.turn,
        key,
        () => globData(snapshot, limit, rootAbs, tctx.sandboxRoot),
        tctx.tenantId,
      )
    : globData(snapshot, limit, rootAbs, tctx.sandboxRoot);
  return { ok: true, data };
}

function grepCacheKey(
  tctx: ToolContext,
  rootAbs: string,
  pattern: string,
  args: { glob?: string; ignoreCase?: boolean; literal?: boolean },
  ctxLines: number,
  limit: number,
  snapshot: ReturnType<typeof treeFingerprint>,
): string {
  if (!snapshot.complete || !snapshot.contentComplete) return '';
  return tctx.cache.makeKey(
    [
      'grep',
      TOOLS_FS_CACHE_VER,
      rootAbs.toLowerCase(),
      pattern,
      args.glob ?? '',
      args.ignoreCase ? 'i' : '',
      args.literal ? 'F' : '',
      String(ctxLines),
      String(limit),
      snapshot.fingerprint,
    ],
    { tenantId: tctx.tenantId },
  );
}

async function runGrep(
  rootAbs: string,
  args: { pattern?: string; glob?: string; ignoreCase?: boolean; literal?: boolean },
  pattern: string,
  limit: number,
  ctxLines: number,
  accept: (rel: string) => boolean,
  signal?: AbortSignal,
): Promise<{ data?: unknown; error?: string }> {
  if (ctxLines === 0) {
    const viaRg = await searchWithRipgrep(
      rootAbs,
      { pattern, glob: args.glob, ignoreCase: args.ignoreCase, literal: args.literal, limit, accept },
      signal,
    );
    if (viaRg) return { data: viaRg };
  }
  const r = grepFiles(rootAbs, {
    pattern,
    literal: args.literal,
    ignoreCase: args.ignoreCase,
    path: '.',
    glob: args.glob,
    contextLines: ctxLines,
    limit,
    accept,
  });
  return r.error ? { error: r.error } : { data: { ...r, engine: 'js' } };
}

export async function grepHandler(
  args: {
    pattern?: string;
    path?: string;
    glob?: string;
    ignoreCase?: boolean;
    literal?: boolean;
    contextLines?: number;
    maxResults?: number;
  },
  tctx: ToolContext,
  projectRoot: string,
): Promise<ToolResult> {
  const pattern = String(args.pattern ?? '');
  if (!pattern) return { ok: false, error: 'pattern 不能为空' };
  const rootAbs = resolveToolPath(tctx, args.path ?? '.');
  if (isReadDeniedFor(tctx, rootAbs, tctx.sandboxRoot, projectRoot))
    return { ok: false, error: '该目录不可读取', failure: { code: 'TOOL_PERMISSION', retryable: false, outcome: 'not_started' } };
  const accept = (rel: string) => !isReadDeniedFor(tctx, resolve(rootAbs, rel), tctx.sandboxRoot, projectRoot);
  if (!existsSync(rootAbs)) return { ok: false, error: missingPathMessage('目录', rootAbs, tctx.sandboxRoot) };
  const limit = Math.min(500, Math.max(1, Math.floor(Number(args.maxResults) || 200)));
  const ctxLines = Math.max(0, Math.min(5, Math.floor(Number(args.contextLines) || 0)));
  const snapshot = treeFingerprint(rootAbs, {
    accept: (rel) => accept(rel) && (!args.glob || matchesGlob(rel, args.glob)),
    maxFiles: 30_000,
    maxMs: 15_000,
    includeContent: true,
    maxContentBytes: 2_000_000,
    maxTotalContentBytes: 8_000_000,
  });
  const key = grepCacheKey(tctx, rootAbs, pattern, args, ctxLines, limit, snapshot);
  const cached = key ? tctx.cache.l2Get(key) : { hit: false };
  if (cached.hit) {
    tctx.trace
      .startStep({ traceId: tctx.traceId ?? '', turn: tctx.turn, type: 'cache_hit', name: 'L2', cacheLayer: 'L2', cacheKey: key })
      .finish({ outputSummary: '搜索结果缓存命中' });
    return { ok: true, data: cached.value };
  }
  const result = await runGrep(rootAbs, args, pattern, limit, ctxLines, accept, tctx.signal);
  if (result.error) return { ok: false, error: result.error };
  if (key) tctx.cache.l2Set(key, result.data, undefined, tctx.tenantId);
  return { ok: true, data: result.data };
}
