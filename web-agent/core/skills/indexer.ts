/**
 * core/skills/indexer.ts —— 技能索引（向量缓存 / 相关性打分 / top-K 注入文本）
 * 从 index.ts 拆出：注入策略与预算口径保持不变，向量不可用时回退 bigram。
 */
import { scoreSkillEntries } from './router';
import type { SkillScanResult } from './scan';
import type { UsageLedger } from './usage';

export interface SkillEmbedding {
  embed(text: string): Promise<number[]>;
}

export interface SkillIndexerOptions {
  scan: (workspace?: string) => SkillScanResult;
  ledger: UsageLedger;
  mode: string;
  topK: number;
  indexMaxTokens: number;
  descMaxChars: number;
  embedding: () => SkillEmbedding | undefined;
  estimateTokens: (text: string) => number;
}

export interface SkillIndexer {
  ensureVectors(workspace?: string): Promise<void>;
  score(query: string, queryVector?: number[], workspace?: string): { name: string; score: number }[];
  build(userText: string, queryVector?: number[], workspace?: string): string | null;
  reset(): void;
}

interface IndexState {
  vectors: Map<string, number[]>;
  signatures: Map<string, string>;
}

const INDEX_HEAD = '【可用技能】需要方法论或领域规范时，先 get_skill("名称") 读全文；技能包附属文件用 get_skill_file。\n';

const vectorKey = (workspace: string, name: string) => `${workspace}\u0000${name}`;

async function ensureVectors(state: IndexState, opts: SkillIndexerOptions, workspace?: string): Promise<void> {
  const embedding = opts.embedding();
  if (!embedding) return;
  const { index, root } = opts.scan(workspace);
  for (const { entry } of index.values()) {
    const signature = `${entry.name}: ${entry.description}`.slice(0, 500);
    const key = vectorKey(root, entry.name);
    if (state.vectors.has(key) && state.signatures.get(key) === signature) continue;
    try {
      const vector = await embedding.embed(signature);
      if (vector.length) {
        state.vectors.set(key, vector);
        state.signatures.set(key, signature);
      }
    } catch {
      /* embedding 不可用 → bigram 回退 */
    }
  }
  const prefix = `${root}\u0000`;
  for (const key of state.vectors.keys()) {
    if (key.startsWith(prefix) && !index.has(key.slice(prefix.length))) {
      state.vectors.delete(key);
      state.signatures.delete(key);
    }
  }
}

function scoreEntries(
  state: IndexState,
  opts: SkillIndexerOptions,
  query: string,
  queryVector?: number[],
  workspace?: string,
): { name: string; score: number }[] {
  const { index, root } = opts.scan(workspace);
  const scoped = new Map<string, number[]>();
  for (const name of index.keys()) {
    const vector = state.vectors.get(vectorKey(root, name));
    if (vector) scoped.set(name, vector);
  }
  return scoreSkillEntries(
    [...index.values()].map(({ entry }) => entry),
    query,
    { queryVector, vectors: scoped },
  );
}

function buildIndex(
  state: IndexState,
  opts: SkillIndexerOptions,
  userText: string,
  queryVector?: number[],
  workspace?: string,
): string | null {
  if (opts.mode === 'off') return null;
  const { index } = opts.scan(workspace);
  if (!index.size) return null;
  const ranked =
    opts.mode === 'all'
      ? [...index.keys()].map((name) => ({ name, score: 1 }))
      : scoreEntries(state, opts, userText, queryVector, workspace).filter((s) => s.score > 0);
  const picked = ranked.slice(0, opts.topK);
  let out = '';
  const shown: string[] = [];
  for (const p of picked) {
    const e = index.get(p.name)?.entry;
    if (!e) continue;
    const desc = e.description.length > opts.descMaxChars ? `${e.description.slice(0, opts.descMaxChars)}…` : e.description;
    const line = `- ${e.name}：${desc}`;
    if (opts.estimateTokens(INDEX_HEAD + out + line) > opts.indexMaxTokens) break;
    out += (out ? '\n' : '') + line;
    shown.push(e.name);
  }
  if (!out) return null;
  const hidden = index.size - shown.length;
  for (const n of shown) {
    opts.ledger.row(n).indexShown++;
    opts.ledger.markDirty();
  }
  return INDEX_HEAD + out + (hidden > 0 ? `\n（另有 ${hidden} 个技能与当前任务相关性低未列出，需要时用 list_skills 查看）` : '');
}

export function createSkillIndexer(opts: SkillIndexerOptions): SkillIndexer {
  const state: IndexState = { vectors: new Map(), signatures: new Map() };
  return {
    ensureVectors: (workspace) => ensureVectors(state, opts, workspace),
    score: (query, queryVector, workspace) => scoreEntries(state, opts, query, queryVector, workspace),
    build: (userText, queryVector, workspace) => buildIndex(state, opts, userText, queryVector, workspace),
    reset: () => {
      state.vectors.clear();
      state.signatures.clear();
    },
  };
}
