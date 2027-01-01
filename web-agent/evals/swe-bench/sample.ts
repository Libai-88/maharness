import { readFileSync } from 'node:fs';
import type { SweInternalInstance, SwePublicTask, SweSampleEntry } from './types';

export const DEFAULT_SWE_SEED = 20261230;
export const DEFAULT_SWE_SAMPLE_SIZE = 30;

/** 确定性 PRNG（mulberry32），保证跨进程/跨时间抽样结果完全一致 */
function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function shuffleDeterministic<T>(items: readonly T[], rand: () => number): T[] {
  const out = [...items];
  for (let i = out.length - 1; i > 0; i -= 1) {
    const j = Math.floor(rand() * (i + 1));
    [out[i], out[j]] = [out[j]!, out[i]!];
  }
  return out;
}

/**
 * 最大余数法分配整数配额；weights 为各分层可用题目数（容量上限）。
 * total 为整数时保证 sum(quotas) === min(total, 可用题总数)，且任何配额不超过该分层容量。
 */
function allocateQuotas(weights: Record<string, number>, total: number, minPerKey = 1): Record<string, number> {
  const keys = Object.keys(weights)
    .filter((k) => weights[k]! > 0)
    .sort();
  const quotas: Record<string, number> = Object.fromEntries(Object.keys(weights).map((k) => [k, 0]));
  if (keys.length === 0 || total <= 0) return quotas;
  const capacity = (key: string) => Math.max(0, Math.floor(weights[key]!));
  const totalCapacity = keys.reduce((sum, key) => sum + capacity(key), 0);
  let remaining = Math.min(Math.floor(total), totalCapacity);
  if (remaining <= 0) return quotas;
  if (minPerKey > 0 && remaining >= keys.length * minPerKey) {
    for (const key of keys) {
      const base = Math.min(minPerKey, capacity(key));
      quotas[key] = base;
      remaining -= base;
    }
  }
  while (remaining > 0) {
    const active = keys.filter((key) => quotas[key]! < capacity(key));
    if (active.length === 0) break;
    const sumW = active.reduce((sum, key) => sum + weights[key]!, 0);
    const remainders: { key: string; frac: number }[] = [];
    let distributed = 0;
    for (const key of active) {
      const exact = (weights[key]! / sumW) * remaining;
      const add = Math.min(Math.floor(exact), capacity(key) - quotas[key]!);
      quotas[key]! += add;
      distributed += add;
      remainders.push({ key, frac: exact - Math.floor(exact) });
    }
    remaining -= distributed;
    if (remaining <= 0) break;
    remainders.sort((a, b) => b.frac - a.frac || a.key.localeCompare(b.key));
    let assigned = false;
    for (const { key } of remainders) {
      if (remaining <= 0) break;
      if (quotas[key]! < capacity(key)) {
        quotas[key]! += 1;
        remaining -= 1;
        assigned = true;
      }
    }
    if (!assigned) break;
  }
  return quotas;
}

export function parseTestIds(raw: unknown): string[] {
  if (Array.isArray(raw)) return raw.map(String);
  if (typeof raw !== 'string' || !raw.trim()) return [];
  try {
    const v = JSON.parse(raw);
    return Array.isArray(v) ? v.map(String) : [];
  } catch {
    return [];
  }
}

export function toInternal(raw: Record<string, unknown>): SweInternalInstance {
  return {
    instanceId: String(raw.instance_id),
    repo: String(raw.repo),
    baseCommit: String(raw.base_commit),
    environmentSetupCommit: String(raw.environment_setup_commit ?? ''),
    difficulty: String(raw.difficulty ?? 'unknown'),
    problemStatement: String(raw.problem_statement ?? ''),
    hintsText: String(raw.hints_text ?? ''),
    patch: String(raw.patch ?? ''),
    testPatch: String(raw.test_patch ?? ''),
    failToPass: parseTestIds(raw.FAIL_TO_PASS),
    passToPass: parseTestIds(raw.PASS_TO_PASS),
    stratumKey: '',
  };
}

/** 公开给 Agent 与样本清单的题目视图：绝不包含 patch/test_patch */
export function toPublicTask(inst: SweInternalInstance): SwePublicTask {
  return {
    instanceId: inst.instanceId,
    repo: inst.repo,
    baseCommit: inst.baseCommit,
    environmentSetupCommit: inst.environmentSetupCommit,
    difficulty: inst.difficulty,
    problemStatement: inst.problemStatement,
    failToPass: inst.failToPass,
    passToPass: inst.passToPass,
  };
}

export function toSampleEntry(inst: SweInternalInstance): SweSampleEntry {
  const { problemStatement: _ps, hintsText: _ht, patch: _p, testPatch: _tp, ...entry } = inst;
  return entry;
}

const DIFFICULTY_ORDER = ['<15 min fix', '15 min - 1 hour', '1-4 hours', '>4 hours'];

/**
 * 按 repo（覆盖全部仓库，最少 1 题）与 difficulty 二级分层、固定 seed 确定性抽样。
 * 注意：返回内部记录含金标 patch，调用方写盘给 Agent 时必须用 toSampleEntry/toPublicTask 脱敏。
 */
export function sampleSweStratified(
  rawList: Record<string, unknown>[],
  options: { size?: number; seed?: number } = {},
): SweInternalInstance[] {
  const size = options.size ?? DEFAULT_SWE_SAMPLE_SIZE;
  const seed = options.seed ?? DEFAULT_SWE_SEED;
  const all = rawList.map(toInternal);
  const byRepo = new Map<string, SweInternalInstance[]>();
  for (const item of all) {
    const arr = byRepo.get(item.repo) ?? [];
    arr.push(item);
    byRepo.set(item.repo, arr);
  }
  const repoWeights: Record<string, number> = {};
  for (const [repo, arr] of byRepo) repoWeights[repo] = arr.length;
  const repoQuotas = allocateQuotas(repoWeights, size, 1);
  const rand = mulberry32(seed);
  const selected: SweInternalInstance[] = [];
  for (const repo of Object.keys(repoQuotas).sort()) {
    const pool = byRepo.get(repo)!;
    const q = repoQuotas[repo]!;
    const byDiff = new Map<string, SweInternalInstance[]>();
    for (const item of pool) {
      const arr = byDiff.get(item.difficulty) ?? [];
      arr.push(item);
      byDiff.set(item.difficulty, arr);
    }
    const diffWeights: Record<string, number> = {};
    for (const [d, arr] of byDiff) diffWeights[d] = arr.length;
    const diffQuotas = allocateQuotas(diffWeights, q, 0);
    for (const diff of DIFFICULTY_ORDER.filter((d) => byDiff.has(d)).concat(
      [...byDiff.keys()].filter((d) => !DIFFICULTY_ORDER.includes(d)).sort(),
    )) {
      const dq = diffQuotas[diff] ?? 0;
      if (dq <= 0) continue;
      const picked = shuffleDeterministic(byDiff.get(diff)!, rand).slice(0, dq);
      for (const p of picked) selected.push({ ...p, stratumKey: `${repo}|${diff}` });
    }
  }
  return selected.sort((a, b) => a.instanceId.localeCompare(b.instanceId));
}

export function loadSweDataset(path: string): Record<string, unknown>[] {
  const parsed = JSON.parse(readFileSync(path, 'utf8'));
  if (!Array.isArray(parsed)) throw new Error(`SWE-bench 数据文件应为数组: ${path}`);
  return parsed as Record<string, unknown>[];
}
