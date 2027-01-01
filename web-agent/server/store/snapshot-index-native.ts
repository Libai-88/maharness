/**
 * server/store/snapshot-index-native.ts —— 由选择性 Rust helper 并行读取并哈希候选文件。
 *
 * 安全边界（敏感/受保护/符号链接/超大文件过滤与沙箱根判定）仍由 TS 的 prepareCandidate
 * 与本文件的 underRoot 完成；Rust 只负责已通过初筛路径的读取与 SHA-256，不接收也未实现安全规则。
 * helper 缺失/失败/返回异常时返回 undefined，由调用方回退到原 TS 同步索引，功能与安全不回退。
 */
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  gitFiles,
  prepareCandidate,
  type SnapshotCandidate,
  type SnapshotEntry,
  type SnapshotIndex,
  type SnapshotIndexOptions,
  type SnapshotSkip,
  walkFiles,
} from './snapshot-index';

const NATIVE_BIN = fileURLToPath(new URL('../../native/rust-index/bin/maharness-native.exe', import.meta.url));
const NATIVE_SUMS = fileURLToPath(new URL('../../native/rust-index/bin/SHA256SUMS', import.meta.url));
const NATIVE_TIMEOUT_MS = 30_000;
const MAX_SKIPS = 100;
const MAX_MTIME_DRIFT_MS = 0.002;
const HASH_RE = /^[0-9a-f]{64}$/;

interface NativeOk {
  status: 'ok';
  rel: string;
  real: string;
  size: number;
  mtimeMs: number;
  hash: string;
}

interface NativeSkip {
  status: 'skip';
  rel: string;
  reason: string;
}

type NativeResult = NativeOk | NativeSkip;

let nativeVerified: boolean | undefined;

function verifyNativeBinary(): boolean {
  if (!existsSync(NATIVE_BIN) || !existsSync(NATIVE_SUMS)) return false;
  try {
    const line = readFileSync(NATIVE_SUMS, 'utf8')
      .split(/\r?\n/)
      .map((row) => row.trim().split(/\s+/))
      .find((parts) => parts[1] === 'maharness-native.exe');
    const expected = line?.[0]?.toLowerCase();
    if (!expected || !HASH_RE.test(expected)) return false;
    const actual = createHash('sha256').update(readFileSync(NATIVE_BIN)).digest('hex');
    return actual === expected;
  } catch {
    return false;
  }
}

/** 仅 Windows x64 且随包 helper 通过 SHA256SUMS 校验时启用；其他平台/异常时自动走 TS 索引。 */
export function nativeIndexAvailable(): boolean {
  if (process.platform !== 'win32' || process.env.MAHARNESS_DISABLE_NATIVE_INDEX === '1') return false;
  if (nativeVerified === undefined) nativeVerified = verifyNativeBinary();
  return nativeVerified;
}

function underRoot(root: string, candidate: string): boolean {
  const base = root.toLowerCase();
  const value = candidate.toLowerCase();
  return value === base || value.startsWith(base + sep);
}

function collectCandidates(
  realRoot: string,
  options: SnapshotIndexOptions,
): { candidates: SnapshotCandidate[]; skipped: SnapshotSkip[]; truncated: boolean } {
  const candidates: SnapshotCandidate[] = [];
  const skipped: SnapshotSkip[] = [];
  let bytes = 0;
  let truncated = false;
  for (const raw of gitFiles(realRoot) ?? walkFiles(realRoot)) {
    const item = prepareCandidate(realRoot, raw, options, skipped);
    if (!item) continue;
    if (candidates.length >= options.maxFiles || bytes + item.stat.size > options.maxBytes) {
      truncated = true;
      break;
    }
    candidates.push(item);
    bytes += item.stat.size;
  }
  return { candidates, skipped, truncated };
}

function runNative(candidates: SnapshotCandidate[]): NativeResult[] | undefined {
  const payload = JSON.stringify({ files: candidates.map((item) => ({ rel: item.rel, abs: item.abs })) });
  let run: ReturnType<typeof spawnSync>;
  try {
    run = spawnSync(NATIVE_BIN, ['hash-files'], {
      input: payload,
      encoding: 'utf8',
      maxBuffer: 256 * 1024 * 1024,
      timeout: NATIVE_TIMEOUT_MS,
      windowsHide: true,
    });
  } catch {
    return undefined;
  }
  if (run.error || run.status !== 0 || typeof run.stdout !== 'string') return undefined;
  try {
    const parsed = JSON.parse(run.stdout) as { results?: unknown };
    return Array.isArray(parsed.results) ? (parsed.results as NativeResult[]) : undefined;
  } catch {
    return undefined;
  }
}

function skippedReason(result: NativeResult | undefined): SnapshotSkip['reason'] {
  if (result?.status === 'skip' && (result.reason === 'symlink' || result.reason === 'changed-while-reading')) {
    return result.reason;
  }
  return 'changed-while-reading';
}

function toEntry(root: string, item: SnapshotCandidate, result: NativeResult | undefined): SnapshotEntry | undefined {
  if (result?.status !== 'ok') return undefined;
  if (!underRoot(root, result.real) || !HASH_RE.test(result.hash)) return undefined;
  if (result.size !== item.stat.size || Math.abs(result.mtimeMs - item.stat.mtimeMs) > MAX_MTIME_DRIFT_MS) return undefined;
  // 跨语言 mtime 浮点表示可能相差 1 ULP；校验未变化后沿用 TS stat 的原始值，保证索引字段逐字节一致。
  return { path: item.rel, size: result.size, hash: result.hash, mtimeMs: item.stat.mtimeMs };
}

function buildIndex(
  realRoot: string,
  candidates: SnapshotCandidate[],
  results: NativeResult[],
  skipped: SnapshotSkip[],
): SnapshotIndex | undefined {
  if (results.length !== candidates.length) return undefined;
  const byRel = new Map<string, NativeResult>();
  for (const result of results) {
    if (typeof result?.rel !== 'string') return undefined;
    byRel.set(result.rel, result);
  }
  const files = new Map<string, SnapshotEntry>();
  for (const item of candidates) {
    const result = byRel.get(item.rel);
    const entry = toEntry(realRoot, item, result);
    if (entry) {
      files.set(item.rel, entry);
      continue;
    }
    const containmentFailed = result?.status === 'ok' && (!underRoot(realRoot, result.real) || !HASH_RE.test(result.hash));
    if (skipped.length < MAX_SKIPS) skipped.push({ path: item.rel, reason: containmentFailed ? 'symlink' : skippedReason(result) });
  }
  return { files, skipped, truncated: false };
}

/**
 * 用 Rust helper 并行哈希建立快照索引；helper 不可用/输入过大/输出不合法时返回 undefined 回退 TS。
 * 返回值的 truncated 由调用方补回（由 collectCandidates 决定并透传）。
 */
export function indexWorkspaceNative(rootInput: string, options: SnapshotIndexOptions): SnapshotIndex | undefined {
  if (!nativeIndexAvailable()) return undefined;
  let realRoot: string;
  try {
    realRoot = realpathSync.native(resolve(rootInput));
  } catch {
    return { files: new Map(), skipped: [], truncated: false };
  }
  const { candidates, skipped, truncated } = collectCandidates(realRoot, options);
  if (candidates.length === 0) return { files: new Map(), skipped, truncated };
  const results = runNative(candidates);
  if (!results) return undefined;
  const index = buildIndex(realRoot, candidates, results, skipped);
  if (!index) return undefined;
  return { ...index, truncated };
}
