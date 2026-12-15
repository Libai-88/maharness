import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { randomUUID } from 'node:crypto';
import type { PluginContext } from '../../kernel/plugin-api';
import { buildFact, normalizeFact, type MemoryFact, type MemoryFactInput } from './schema';
import { inspectMemoryText } from './privacy';

const MAX_FACTS = 500;
const MAX_FACTS_PER_TENANT = 200;
export const BLOCK_NAME_MAX = 32;
export const BLOCK_CONTENT_MAX = 1000;
export const MAX_BLOCKS_PER_TENANT = 32;

export type Fact = MemoryFact;

export interface MemoryBlock {
  content: string;
  ts: number;
}

export interface EmbeddingService {
  model: string;
  embed(text: string): Promise<number[]>;
}

interface MemoryData {
  facts: Fact[];
  blocks: Record<string, MemoryBlock>;
  vectors?: Record<string, number[]>;
}

export interface MemoryRuntime {
  facts: Fact[];
  blocks: Record<string, MemoryBlock>;
  vectors: Record<string, number[]>;
  embedding(): EmbeddingService | undefined;
  persist(): void;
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

function loadMemory(memoryFile: string): MemoryData {
  try {
    if (!existsSync(memoryFile)) return { facts: [], blocks: {}, vectors: {} };
    const raw = JSON.parse(readFileSync(memoryFile, 'utf-8')) as Partial<MemoryData>;
    return { facts: sanitizeFacts(raw), blocks: sanitizeBlocks(raw), vectors: sanitizeVectors(raw) };
  } catch {
    return { facts: [], blocks: {}, vectors: {} };
  }
}

function saveMemory(memoryFile: string, data: MemoryData): void {
  try {
    mkdirSync(dirname(memoryFile), { recursive: true });
    const tmp = `${memoryFile}.tmp`;
    writeFileSync(tmp, JSON.stringify(data, null, 2), 'utf8');
    renameSync(tmp, memoryFile);
  } catch {
    /* 持久化失败不阻断对话 */
  }
}

function evictFacts(facts: Fact[], vectors: Record<string, number[]>, keep: number, tenantId?: string): void {
  const pool = tenantId ? facts.filter((fact) => fact.tenantId === tenantId) : facts;
  if (pool.length <= keep) return;
  for (const removed of [...pool].sort((a, b) => a.ts - b.ts).slice(0, pool.length - keep)) {
    const index = facts.indexOf(removed);
    if (index >= 0) facts.splice(index, 1);
    delete vectors[removed.id];
  }
}

function createRemember(
  facts: Fact[],
  vectors: Record<string, number[]>,
  getEmbedding: () => EmbeddingService | undefined,
  persist: () => void,
): MemoryRuntime['remember'] {
  return async (text, input = {}) => {
    if (inspectMemoryText(text).sensitive) return undefined;
    const f = buildFact(randomUUID(), text, Date.now(), input);
    for (const conflictId of f.conflictsWith) {
      const conflict = facts.find((item) => item.id === conflictId && item.tenantId === f.tenantId);
      if (conflict && !conflict.conflictsWith.includes(f.id)) conflict.conflictsWith.push(f.id);
    }
    facts.push(f);
    evictFacts(facts, vectors, MAX_FACTS_PER_TENANT, f.tenantId);
    evictFacts(facts, vectors, MAX_FACTS);
    const embedding = getEmbedding();
    if (embedding) {
      try {
        const vector = await embedding.embed(text.slice(0, 500));
        if (vector.length) vectors[f.id] = vector;
      } catch {
        /* embedding 不可用 → 保留 bigram 路径 */
      }
    }
    persist();
    return f;
  };
}

export function createMemoryRuntime(ctx: PluginContext): MemoryRuntime {
  const memoryFile = join(ctx.paths.data, 'memory.json');
  const { facts, blocks, vectors: initialVectors } = loadMemory(memoryFile);
  const vectors = initialVectors ?? {};
  let embedding: EmbeddingService | undefined;
  ctx.inject('service:embedding', (value) => {
    embedding = value as EmbeddingService | undefined;
  });

  const persist = () => saveMemory(memoryFile, { facts, blocks, vectors });
  const blockKey = (tenantId: string, name: string): string => `${tenantId}\0${name}`;
  const setBlock = (tenantId: string, name: string, content: string): MemoryBlock => {
    blocks[blockKey(tenantId, name)] = { content, ts: Date.now() };
    persist();
    return blocks[blockKey(tenantId, name)] as MemoryBlock;
  };
  const deleteBlock = (tenantId: string, name: string): boolean => {
    const key = blockKey(tenantId, name);
    if (!(key in blocks)) return false;
    delete blocks[key];
    persist();
    return true;
  };
  const remember = createRemember(facts, vectors, () => embedding, persist);

  return {
    facts,
    blocks,
    vectors,
    embedding: () => embedding,
    persist,
    blockKey,
    setBlock,
    deleteBlock,
    remember,
  };
}
