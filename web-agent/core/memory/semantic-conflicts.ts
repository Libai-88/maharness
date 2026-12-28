import { bigramSet, cosineSimilarity } from './sdk';
import { isFactActive, type MemoryFact } from './schema';
import { normalizeMemoryKey } from './extract-rules';
import type { MemoryCandidateConflict } from './governance-types';
import { detectMultiHopConflicts, multiHopConflictView } from './multihop-conflicts';

export interface DuplicateMatch {
  factId: string;
  score: number;
}

const NEGATION = /(?:不喜欢|不想要|不想|不要|不能|不得|不用|不使用|禁止|避免|拒绝|从不|绝不|不再|千万别|别用|别把|别在|别再|别总|勿)/;
const NEGATION_REPLACERS: [RegExp, string][] = [
  [/不喜欢|讨厌|反感/g, '喜欢'],
  [/不要|不能|不得|不使用|不用|禁止|避免|拒绝|从不|绝不|不再|千万别|别总|别用|别把|别在|别再|勿/g, ''],
  [/不/g, ''],
];
const ANTONYM_PAIRS: [string, string][] = [
  ['喜欢', '讨厌'],
  ['喜欢', '反感'],
  ['深色', '浅色'],
  ['暗色', '亮色'],
  ['开启', '关闭'],
  ['打开', '关闭'],
  ['启用', '禁用'],
  ['允许', '禁止'],
  ['总是', '从不'],
  ['必须', '不要'],
  ['中文', '英文'],
  ['本地', '云端'],
  ['保留', '删除'],
];
const ATTRIBUTE_PATTERNS: { attr: string; re: RegExp }[] = [
  { attr: 'replyLanguage', re: /(?:用|使用|采用|改用)\s*([^\s，。；]{1,12}?)\s*(?:来)?(?:回复|回答|交流|对话)/ },
  { attr: 'replyLanguage', re: /(?:回复|回答|交流|对话)(?:语言|模式)?\s*(?:是|为|用|偏好|统一用|改用)?\s*([^\s，。；]{1,12})/ },
  { attr: 'codeLanguage', re: /(?:用|使用|采用|改用)\s*([^\s，。；]{1,12}?)\s*(?:来)?(?:编程|开发|写代码|写程序)/ },
  { attr: 'codeLanguage', re: /(?:编程|开发)(?:语言)?\s*(?:是|为|用|偏好|统一用|改用)?\s*([^\s，。；]{1,12})/ },
  { attr: 'location', re: /(?:住在|生活在|定居在|坐标)\s*([^\s，。；]{1,16})/ },
];

function cleanKey(text: string): string {
  return text
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, '');
}

/** 字符二元组 Jaccard；无 bigram 时退化为字符集合重合。 */
export function lexicalSimilarity(a: string, b: string): number {
  const ka = cleanKey(a);
  const kb = cleanKey(b);
  if (!ka || !kb) return 0;
  if (ka === kb) return 1;
  const sa = bigramSet(ka);
  const sb = bigramSet(kb);
  if (!sa.size || !sb.size) return 0;
  let inter = 0;
  for (const gram of sa) if (sb.has(gram)) inter += 1;
  return inter / (sa.size + sb.size - inter);
}

function vectorSimilarity(a?: number[], b?: number[]): number | undefined {
  if (!a?.length || !b?.length || a.length !== b.length) return undefined;
  return Math.max(0, Math.min(1, cosineSimilarity(a, b)));
}

/** 综合相似度：双方都有向量时用余弦，否则用 bigram Jaccard。 */
export function combinedSimilarity(textA: string, vecA: number[] | undefined, textB: string, vecB: number[] | undefined): number {
  return vectorSimilarity(vecA, vecB) ?? lexicalSimilarity(textA, textB);
}

export function stripNegation(text: string): string {
  let out = text.normalize('NFKC');
  for (const [re, replacement] of NEGATION_REPLACERS) out = out.replace(re, replacement);
  return cleanKey(out);
}

function hasNegation(text: string): boolean {
  return NEGATION.test(text.normalize('NFKC'));
}

function coreForAntonym(text: string): string {
  let out = text.normalize('NFKC');
  for (const [left, right] of ANTONYM_PAIRS) {
    out = out.split(left).join('').split(right).join('');
  }
  return cleanKey(out);
}

function antonymConflict(a: string, b: string): boolean {
  for (const [left, right] of ANTONYM_PAIRS) {
    const crossed =
      (a.includes(left) && b.includes(right) && !b.includes(left)) || (b.includes(left) && a.includes(right) && !a.includes(left));
    if (!crossed) continue;
    const ca = coreForAntonym(a);
    const cb = coreForAntonym(b);
    if (ca === cb && ca.length >= 2) return true;
    if (lexicalSimilarity(ca, cb) >= 0.45) return true;
  }
  return false;
}

function attributesOf(text: string): Map<string, string> {
  const attrs = new Map<string, string>();
  for (const { attr, re } of ATTRIBUTE_PATTERNS) {
    const match = re.exec(text);
    const value = match?.[1] ? cleanKey(match[1]) : '';
    if (value && value.length <= 24 && !attrs.has(attr)) attrs.set(attr, value);
  }
  return attrs;
}

function valueMismatch(a: string, b: string): boolean {
  const attrsA = attributesOf(a);
  if (!attrsA.size) return false;
  const attrsB = attributesOf(b);
  for (const [attr, valueA] of attrsA) {
    const valueB = attrsB.get(attr);
    if (!valueB || valueA === valueB) continue;
    if (valueA.includes(valueB) || valueB.includes(valueA)) continue;
    return true;
  }
  return false;
}

function evaluatePair(
  text: string,
  vector: number[] | undefined,
  fact: MemoryFact,
  factVector: number[] | undefined,
  threshold: number,
): { reason: MemoryCandidateConflict['reason']; score: number } | undefined {
  if (valueMismatch(text, fact.text)) return { reason: 'value_mismatch', score: 0.95 };
  const lexical = lexicalSimilarity(text, fact.text);
  const semantic = vectorSimilarity(vector, factVector);
  const sim = semantic ?? lexical;
  const negationA = hasNegation(text);
  const negationB = hasNegation(fact.text);
  if (negationA !== negationB) {
    const stripped = lexicalSimilarity(stripNegation(text), stripNegation(fact.text));
    if (stripped >= 0.55 || (semantic !== undefined && semantic >= threshold && stripped >= 0.25)) {
      return { reason: 'negation', score: Math.max(stripped, semantic ?? 0) };
    }
  }
  if (antonymConflict(text, fact.text) && sim >= 0.35) return { reason: 'antonym', score: sim };
  return undefined;
}

/** 在活跃长期记忆里查找与候选文本语义冲突的事实（否定/反义词/同属性不同取值）。 */
export function detectSemanticConflicts(
  text: string,
  vector: number[] | undefined,
  facts: MemoryFact[],
  vectors: Record<string, number[]>,
  threshold: number,
  now: number,
): MemoryCandidateConflict[] {
  const hits: MemoryCandidateConflict[] = [];
  const active: MemoryFact[] = [];
  for (const fact of facts) {
    if (!isFactActive(fact, now)) continue;
    active.push(fact);
    const hit = evaluatePair(text, vector, fact, vectors[fact.id], threshold);
    if (hit) hits.push({ factId: fact.id, score: Math.round(hit.score * 1000) / 1000, reason: hit.reason });
  }
  const seen = new Set(hits.map((hit) => hit.factId));
  for (const hit of detectMultiHopConflicts(text, active)) {
    if (seen.has(hit.factId)) continue;
    hits.push(multiHopConflictView(hit));
  }
  return hits.sort((a, b) => b.score - a.score).slice(0, 20);
}

/** 语义/词法查重：返回最相似的活跃事实；超过阈值判定为重复。 */
export function findDuplicateFact(
  text: string,
  vector: number[] | undefined,
  facts: MemoryFact[],
  vectors: Record<string, number[]>,
  threshold: number,
  now: number,
): DuplicateMatch | undefined {
  const key = normalizeMemoryKey(text);
  let best: DuplicateMatch | undefined;
  for (const fact of facts) {
    if (!isFactActive(fact, now)) continue;
    let score = combinedSimilarity(text, vector, fact.text, vectors[fact.id]);
    if (key && key === normalizeMemoryKey(fact.text)) score = 1;
    if (score >= threshold && (!best || score > best.score)) best = { factId: fact.id, score };
  }
  return best;
}
