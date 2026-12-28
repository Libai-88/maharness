import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { randomUUID } from 'node:crypto';
import type { PluginContext } from '../../kernel/plugin-api';
import { MemoryRuntimeError } from './errors';
import { EMBEDDING_DEFAULTS, normalizeEmbeddingConfig, normalizeUsageMap } from './embedding-config';
import type { EmbeddingService } from './embedding-service';
import type { EmbeddingVaultAccess, MemoryEmbeddingConfig, MemoryEmbeddingUsage, MemoryEmbeddingView } from './embedding-types';
import type { MemoryForgetItem } from './forget-types';
import type { MemoryCandidate, MemoryGovernancePolicy } from './governance-types';
import { DEFAULT_POLICY, normalizePolicy, sanitizeCandidates, sanitizeForgetQueue } from './governance-store';
import { buildFact, normalizeFact, type MemoryFact, type MemoryFactInput } from './schema';
import { inspectMemoryText } from './privacy';
import { createEmbeddingRuntime, type EmbeddingRuntime } from './runtime-embedding';

export { MemoryRuntimeError } from './errors';
export type { EmbeddingService } from './embedding-service';

const MAX_FACTS = 500;
export const MAX_FACTS_PER_TENANT = 200;
export const FACT_TEXT_MAX = 1000;
export const BLOCK_NAME_MAX = 32;
export const BLOCK_CONTENT_MAX = 1000;
export const MAX_BLOCKS_PER_TENANT = 32;

export type Fact = MemoryFact;

export interface MemoryBlock {
  content: string;
  ts: number;
}

interface MemoryData {
  facts: Fact[];
  blocks: Record<string, MemoryBlock>;
  vectors: Record<string, number[]>;
  candidates: MemoryCandidate[];
  forgetQueue: MemoryForgetItem[];
  embeddingConfig: MemoryEmbeddingConfig;
  embeddingUsage: Record<string, MemoryEmbeddingUsage>;
  policy: MemoryGovernancePolicy;
}

export interface MemoryRuntime {
  facts: Fact[];
  blocks: Record<string, MemoryBlock>;
  vectors: Record<string, number[]>;
  candidates: MemoryCandidate[];
  forgetQueue: MemoryForgetItem[];
  embeddingConfig: MemoryEmbeddingConfig;
  embeddingUsage: Record<string, MemoryEmbeddingUsage>;
  policy: MemoryGovernancePolicy;
  embedding(tenantId?: string): EmbeddingService | undefined;
  embedText(tenantId: string, text: string): Promise<number[] | undefined>;
  setEmbeddingConfig(next: MemoryEmbeddingConfig): void;
  setEmbeddingVault(vault: EmbeddingVaultAccess | undefined): void;
  embeddingVault(): EmbeddingVaultAccess | undefined;
  embeddingView(tenantId: string, now?: number): MemoryEmbeddingView;
  persist(): void;
  /** 同步事务：任何一步失败都会恢复内存快照，持久化失败抛 MemoryRuntimeError。 */
  transaction<T>(mutate: () => T): T;
  blockKey(tenantId: string, name: string): string;
  setBlock(tenantId: string, name: string, content: string): MemoryBlock;
  deleteBlock(tenantId: string, name: string): boolean;
  remember(text: string, input?: MemoryFactInput): Promise<Fact | undefined>;
}

function sanitizeVectors(raw: Partial<MemoryData>): Record<string, number[]> {
  const source = raw.vectors && typeof raw.vectors === 'object' ? raw.vectors : {};
  const vectors: Record<string, number[]> = {};
  for (const [id, vector] of Object.entries(source)) {
    if (Array.isArray(vector) && vector.length > 0 && vector.every((n) => typeof n === 'number' && Number.isFinite(n)))
      vectors[id] = vector;
  }
  return vectors;
}

function sanitizeBlocks(raw: Partial<MemoryData>): Record<string, MemoryBlock> {
  const blocks: Record<string, MemoryBlock> = {};
  if (!raw.blocks || typeof raw.blocks !== 'object') return blocks;
  for (const [key, value] of Object.entries(raw.blocks)) {
    if (!value || typeof value !== 'object') continue;
    const block = value as MemoryBlock;
    if (typeof block.content !== 'string' || !Number.isFinite(block.ts)) continue;
    blocks[key.includes('\0') ? key : `default\0${key}`] = block;
  }
  return blocks;
}

function sanitizeFacts(raw: Partial<MemoryData>): Fact[] {
  if (!Array.isArray(raw.facts)) return [];
  return raw.facts
    .filter(
      (fact): fact is Fact =>
        !!fact && typeof fact === 'object' && typeof fact.id === 'string' && typeof fact.text === 'string' && typeof fact.ts === 'number',
    )
    .map((fact) => normalizeFact(fact));
}

function emptyData(): MemoryData {
  return {
    facts: [],
    blocks: {},
    vectors: {},
    candidates: [],
    forgetQueue: [],
    embeddingConfig: { ...EMBEDDING_DEFAULTS },
    embeddingUsage: {},
    policy: { ...DEFAULT_POLICY },
  };
}

function loadMemory(memoryFile: string): MemoryData {
  const fallback = emptyData();
  try {
    if (!existsSync(memoryFile)) return fallback;
    const raw = JSON.parse(readFileSync(memoryFile, 'utf-8')) as Partial<MemoryData>;
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return fallback;
    return {
      facts: sanitizeFacts(raw),
      blocks: sanitizeBlocks(raw),
      vectors: sanitizeVectors(raw),
      candidates: sanitizeCandidates(raw.candidates),
      forgetQueue: sanitizeForgetQueue(raw.forgetQueue),
      embeddingConfig: normalizeEmbeddingConfig(raw.embeddingConfig),
      embeddingUsage: normalizeUsageMap(raw.embeddingUsage, Date.now()),
      policy: normalizePolicy(raw.policy),
    };
  } catch {
    return fallback;
  }
}

function saveMemoryStrict(memoryFile: string, data: MemoryData): void {
  mkdirSync(dirname(memoryFile), { recursive: true });
  const tmp = `${memoryFile}.${process.pid}.${Date.now()}.tmp`;
  try {
    writeFileSync(tmp, JSON.stringify(data, null, 2), 'utf8');
    renameSync(tmp, memoryFile);
  } catch (error) {
    try {
      rmSync(tmp, { force: true });
    } catch {
      /* 清理临时文件失败不覆盖原始错误 */
    }
    throw error;
  }
}

function saveMemory(memoryFile: string, data: MemoryData): void {
  try {
    saveMemoryStrict(memoryFile, data);
  } catch {
    /* 持久化失败不阻断对话 */
  }
}

function evictFacts(facts: Fact[], vectors: Record<string, number[]>, keep: number, tenantId?: string): void {
  const pool = tenantId ? facts.filter((fact) => fact.tenantId === tenantId) : facts;
  if (pool.length <= keep) return;
  for (const removed of [...pool].sort((a, b) => Number(a.pinned) - Number(b.pinned) || a.ts - b.ts).slice(0, pool.length - keep)) {
    const index = facts.indexOf(removed);
    if (index >= 0) facts.splice(index, 1);
    delete vectors[removed.id];
  }
}

function createRemember(
  facts: Fact[],
  vectors: Record<string, number[]>,
  embed: (tenantId: string, text: string) => Promise<number[] | undefined>,
  persist: () => void,
): MemoryRuntime['remember'] {
  return async (text, input = {}) => {
    const normalized = text.trim();
    if (!normalized || normalized.length > FACT_TEXT_MAX) return undefined;
    if (inspectMemoryText(normalized).sensitive) return undefined;
    const f = buildFact(randomUUID(), normalized, Date.now(), input);
    for (const conflictId of f.conflictsWith) {
      const conflict = facts.find((item) => item.id === conflictId && item.tenantId === f.tenantId);
      if (conflict && !conflict.conflictsWith.includes(f.id)) conflict.conflictsWith.push(f.id);
    }
    facts.push(f);
    evictFacts(facts, vectors, MAX_FACTS_PER_TENANT, f.tenantId);
    evictFacts(facts, vectors, MAX_FACTS);
    const vector = await embed(f.tenantId, normalized);
    if (vector?.length) vectors[f.id] = vector;
    persist();
    return f;
  };
}

interface MemorySnapshot {
  facts: Fact[];
  blocks: Record<string, MemoryBlock>;
  vectors: Record<string, number[]>;
  candidates: MemoryCandidate[];
  forgetQueue: MemoryForgetItem[];
  embeddingConfig: MemoryEmbeddingConfig;
  embeddingUsage: Record<string, MemoryEmbeddingUsage>;
  policy: MemoryGovernancePolicy;
}

function cloneCandidate(item: MemoryCandidate): MemoryCandidate {
  return {
    ...item,
    origin: { ...item.origin },
    originFingerprints: [...item.originFingerprints],
    conflictsWith: item.conflictsWith.map((conflict) => ({ ...conflict })),
  };
}

function snapshotMemory(data: MemoryData): MemorySnapshot {
  return {
    facts: data.facts.map((fact) => ({ ...fact, conflictsWith: [...fact.conflictsWith] })),
    blocks: Object.fromEntries(Object.entries(data.blocks).map(([key, block]) => [key, { ...block }])),
    vectors: Object.fromEntries(Object.entries(data.vectors).map(([key, vector]) => [key, [...vector]])),
    candidates: data.candidates.map(cloneCandidate),
    forgetQueue: data.forgetQueue.map((item) => ({ ...item })),
    embeddingConfig: { ...data.embeddingConfig },
    embeddingUsage: Object.fromEntries(Object.entries(data.embeddingUsage).map(([key, used]) => [key, { ...used }])),
    policy: { ...data.policy },
  };
}

function replaceRecord<T>(target: Record<string, T>, source: Record<string, T>, clone: (value: T) => T): void {
  for (const key of Object.keys(target)) delete target[key];
  for (const [key, value] of Object.entries(source)) target[key] = clone(value);
}

function restoreMemory(data: MemoryData, snap: MemorySnapshot): void {
  data.facts.splice(0, data.facts.length, ...snap.facts);
  replaceRecord(data.blocks, snap.blocks, (block) => ({ ...block }));
  replaceRecord(data.vectors, snap.vectors, (vector) => [...vector]);
  data.candidates.splice(0, data.candidates.length, ...snap.candidates);
  data.forgetQueue.splice(0, data.forgetQueue.length, ...snap.forgetQueue);
  Object.assign(data.embeddingConfig, snap.embeddingConfig);
  replaceRecord(data.embeddingUsage, snap.embeddingUsage, (used) => ({ ...used }));
  Object.assign(data.policy, snap.policy);
}

function createTransaction(memoryFile: string, data: MemoryData): MemoryRuntime['transaction'] {
  return <T>(mutate: () => T): T => {
    const snap = snapshotMemory(data);
    let result: T;
    try {
      result = mutate();
    } catch (error) {
      restoreMemory(data, snap);
      throw error;
    }
    try {
      saveMemoryStrict(memoryFile, data);
    } catch {
      restoreMemory(data, snap);
      throw new MemoryRuntimeError(500, 'MEMORY_PERSIST_FAILED', '保存长期记忆失败，请检查数据目录权限或磁盘空间');
    }
    return result;
  };
}

export function createMemoryRuntime(ctx: PluginContext): MemoryRuntime {
  const memoryFile = join(ctx.paths.data, 'memory.json');
  const data = loadMemory(memoryFile);
  const persist = () => saveMemory(memoryFile, data);
  const embeddings: EmbeddingRuntime = createEmbeddingRuntime(data.embeddingConfig, data.embeddingUsage);
  let embeddingVault: EmbeddingVaultAccess | undefined;
  ctx.inject('service:embedding', (value) => embeddings.setInjected(value as EmbeddingService | undefined));
  const transaction = createTransaction(memoryFile, data);
  const blockKey = (tenantId: string, name: string): string => `${tenantId}\0${name}`;
  const setBlock = (tenantId: string, name: string, content: string): MemoryBlock => {
    data.blocks[blockKey(tenantId, name)] = { content, ts: Date.now() };
    persist();
    return data.blocks[blockKey(tenantId, name)] as MemoryBlock;
  };
  const deleteBlock = (tenantId: string, name: string): boolean => {
    const key = blockKey(tenantId, name);
    if (!(key in data.blocks)) return false;
    delete data.blocks[key];
    persist();
    return true;
  };
  const embedText = (tenantId: string, text: string) => embeddings.embedText(tenantId, text, persist);
  const remember = createRemember(data.facts, data.vectors, embedText, persist);

  return {
    facts: data.facts,
    blocks: data.blocks,
    vectors: data.vectors,
    candidates: data.candidates,
    forgetQueue: data.forgetQueue,
    embeddingConfig: data.embeddingConfig,
    embeddingUsage: data.embeddingUsage,
    policy: data.policy,
    embedding: (tenantId = 'default') => embeddings.active(tenantId),
    embedText,
    setEmbeddingConfig: (next) => embeddings.setConfig(next),
    setEmbeddingVault: (vault) => {
      embeddingVault = vault;
      embeddings.setVault(vault);
    },
    embeddingVault: () => embeddingVault,
    embeddingView: (tenantId, now = Date.now()) => embeddings.view(tenantId, now),
    persist,
    transaction,
    blockKey,
    setBlock,
    deleteBlock,
    remember,
  };
}
