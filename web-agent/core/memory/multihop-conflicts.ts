import type { MemoryCandidateConflict } from './governance-types';
import type { MemoryFact } from './schema';

type Relation = 'alias' | 'reports_to' | 'manages' | 'reply_language' | 'code_language' | 'theme' | 'location';

export interface FactTriple {
  factId: string;
  subject: string;
  relation: Relation;
  object: string;
}

export interface MultiHopHit {
  factId: string;
  score: number;
  hops: number;
  path: string[];
  reason: 'multi_hop';
}

const RELATION_LABEL: Record<Relation, string> = {
  alias: '别名',
  reports_to: '上级',
  manages: '下级',
  reply_language: '回复语言',
  code_language: '编程语言',
  theme: '主题',
  location: '所在地',
};

const INVERSE: Partial<Record<Relation, Relation>> = { reports_to: 'manages', manages: 'reports_to' };
const FUNCTIONAL: Relation[] = ['reports_to', 'manages', 'reply_language', 'code_language', 'theme', 'location'];

const ALIAS_PATTERNS: RegExp[] = [
  /^(.{1,24}?)(?:也叫|又叫|又名|又称|的别名叫|别名是|的别名是|别名|aka)\s*[:：]?\s*(.{1,24})$/i,
  /^(.{1,32}?)\s+(?:is also known as|also known as|aka)\s+(.{1,32})$/i,
];

const RELATION_PATTERNS: { relation: Relation; re: RegExp }[] = [
  { relation: 'reports_to', re: /^(.{1,24}?)的(?:直接)?(?:上级|负责人|主管)(?:是|为)\s*(.{1,32})$/ },
  { relation: 'manages', re: /^(.{1,24}?)的(?:直接)?下级(?:是|为)\s*(.{1,32})$/ },
  { relation: 'reports_to', re: /^(.{1,32}?)(?:'s)?\s+(?:manager|boss)\s+(?:is|=)\s*(.{1,32})$/i },
  { relation: 'reports_to', re: /^(.{1,32}?)\s+reports\s+to\s+(.{1,32})$/i },
  { relation: 'manages', re: /^(.{1,32}?)\s+manages\s+(.{1,32})$/i },
  { relation: 'reply_language', re: /^(.{1,24}?)(?:的)?(?:回复语言|回答语言)(?:是|为|用|统一用|改用)\s*(.{1,24})$/ },
  { relation: 'code_language', re: /^(.{1,24}?)(?:的)?(?:编程语言|开发语言)(?:是|为|用|统一用|改用)\s*(.{1,24})$/ },
  { relation: 'theme', re: /^(.{1,24}?)(?:的)?(?:主题|配色|颜色主题)(?:是|为|偏好|统一用|改用)\s*(.{1,32})$/ },
  { relation: 'location', re: /^(.{1,24}?)(?:的)?(?:居住地|所在地|城市)(?:是|为|在)\s*(.{1,32})$/ },
  { relation: 'location', re: /^(.{1,24}?)(?:住在|生活在|定居在)\s*(.{1,32})$/ },
  { relation: 'reply_language', re: /^(.{1,32}?)(?:'s)?\s+(?:preferred\s+)?reply\s+language\s+(?:is|=)\s*(.{1,24})$/i },
  { relation: 'code_language', re: /^(.{1,32}?)(?:'s)?\s+(?:code|programming)\s+language\s+(?:is|=)\s*(.{1,24})$/i },
  { relation: 'theme', re: /^(.{1,32}?)(?:'s)?\s+(?:theme|color\s+theme)\s+(?:is|=)\s*(.{1,32})$/i },
  { relation: 'location', re: /^(.{1,32}?)(?:'s)?\s+location\s+(?:is|=)\s*(.{1,32})$/i },
  { relation: 'location', re: /^(.{1,32}?)\s+lives\s+in\s+(.{1,32})$/i },
];

export function entityKey(text: string): string {
  return text
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, '');
}

function cleanValue(raw: string): string {
  return raw
    .trim()
    .replace(/^["'“”‘’《》]+|["'“”‘’《》]+$/g, '')
    .replace(/[，。；;,.!?！？]+$/g, '')
    .trim();
}

function matchFirst(text: string, patterns: RegExp[]): [string, string] | undefined {
  for (const re of patterns) {
    const match = re.exec(text);
    if (!match?.[1] || !match[2]) continue;
    const subject = cleanValue(match[1]);
    const object = cleanValue(match[2]);
    if (subject && object && entityKey(subject) && entityKey(object)) return [subject, object];
  }
  return undefined;
}

function extractFromLine(line: string, factId: string): FactTriple | undefined {
  const trimmed = line
    .trim()
    .replace(/^[-*•]\s*/, '')
    .replace(/[。；;]+$/, '')
    .trim();
  if (!trimmed) return undefined;
  const alias = matchFirst(trimmed, ALIAS_PATTERNS);
  if (alias) return { factId, subject: alias[0], relation: 'alias', object: alias[1] };
  for (const { relation, re } of RELATION_PATTERNS) {
    const match = re.exec(trimmed);
    if (!match?.[1] || !match[2]) continue;
    const subject = cleanValue(match[1]);
    const object = cleanValue(match[2]);
    if (subject && object && entityKey(subject) && entityKey(object)) return { factId, subject, relation, object };
  }
  return undefined;
}

/** 从一条自然语言陈述中抽取别名与功能性关系三元组（确定性、本地、无模型）。 */
export function extractFactTriples(text: string, factId: string): FactTriple[] {
  const out: FactTriple[] = [];
  for (const line of text.split(/[\n；;]+/).slice(0, 8)) {
    const triple = extractFromLine(line, factId);
    if (triple) out.push(triple);
  }
  return out;
}

interface AliasEdge {
  key: string;
  display: string;
}

function buildAliasGraph(facts: MemoryFact[], candidateTriples: FactTriple[]): Map<string, AliasEdge[]> {
  const graph = new Map<string, AliasEdge[]>();
  const link = (from: string, to: string, toDisplay: string) => {
    const list = graph.get(from) ?? [];
    if (!list.some((edge) => edge.key === to)) list.push({ key: to, display: toDisplay });
    graph.set(from, list);
  };
  const triples = [...candidateTriples, ...facts.flatMap((fact) => extractFactTriples(fact.text, fact.id))];
  for (const triple of triples) {
    if (triple.relation !== 'alias') continue;
    const a = entityKey(triple.subject);
    const b = entityKey(triple.object);
    if (!a || !b || a === b) continue;
    link(a, b, triple.object);
    link(b, a, triple.subject);
  }
  return graph;
}

function findAliasPath(
  graph: Map<string, AliasEdge[]>,
  startKey: string,
  targetKey: string,
  startDisplay: string,
  maxEdges: number,
): AliasEdge[] | undefined {
  if (maxEdges < 1 || startKey === targetKey) return undefined;
  const queue: { key: string; path: AliasEdge[] }[] = [{ key: startKey, path: [{ key: startKey, display: startDisplay }] }];
  const visited = new Set<string>([startKey]);
  while (queue.length) {
    const current = queue.shift();
    if (!current || current.path.length - 1 >= maxEdges) continue;
    for (const edge of graph.get(current.key) ?? []) {
      if (edge.key === targetKey) return [...current.path, edge];
      if (visited.has(edge.key)) continue;
      visited.add(edge.key);
      queue.push({ key: edge.key, path: [...current.path, edge] });
    }
  }
  return undefined;
}

function aliasPathStrings(path: AliasEdge[]): string[] {
  const parts: string[] = [];
  for (const [index, node] of path.entries()) {
    if (index > 0) parts.push(RELATION_LABEL.alias);
    parts.push(node.display);
  }
  return parts;
}

function sameValue(a: string, b: string): boolean {
  const ka = entityKey(a);
  const kb = entityKey(b);
  return ka === kb || ka.includes(kb) || kb.includes(ka);
}

/** 检测多跳冲突：别名链上的同属性矛盾（≥2 跳）与上下级逆关系矛盾；返回按事实去重后的最高分项。 */
export function detectMultiHopConflicts(text: string, facts: MemoryFact[], options: { maxDepth?: number } = {}): MultiHopHit[] {
  const maxDepth = Math.min(5, Math.max(2, Math.trunc(options.maxDepth ?? 3)));
  const candidateTriples = extractFactTriples(text, 'candidate').filter((triple) => triple.relation !== 'alias');
  if (!candidateTriples.length) return [];
  const factTripleMap = facts.map((fact) => ({ fact, triples: extractFactTriples(fact.text, fact.id) }));
  const graph = buildAliasGraph(facts, candidateTriples);
  const best = new Map<string, MultiHopHit>();
  const remember = (hit: MultiHopHit) => {
    const prev = best.get(hit.factId);
    if (!prev || hit.score > prev.score) best.set(hit.factId, hit);
  };
  for (const candidate of candidateTriples) rememberAttributeHits(candidate, factTripleMap, graph, maxDepth, remember);
  for (const candidate of candidateTriples) rememberInverseHits(candidate, factTripleMap, graph, remember);
  return [...best.values()].sort((a, b) => b.score - a.score).slice(0, 8);
}

function rememberAttributeHits(
  candidate: FactTriple,
  entries: { fact: MemoryFact; triples: FactTriple[] }[],
  graph: Map<string, AliasEdge[]>,
  maxDepth: number,
  remember: (hit: MultiHopHit) => void,
): void {
  if (!FUNCTIONAL.includes(candidate.relation)) return;
  const subjectKey = entityKey(candidate.subject);
  for (const { fact, triples } of entries) {
    for (const triple of triples) {
      if (triple.relation !== candidate.relation || sameValue(triple.object, candidate.object)) continue;
      const targetKey = entityKey(triple.subject);
      if (targetKey === subjectKey) continue;
      const path = findAliasPath(graph, subjectKey, targetKey, candidate.subject, maxDepth - 1);
      if (!path) continue;
      const hops = path.length - 1 + 1;
      remember({
        factId: fact.id,
        score: Math.round(Math.max(0.8, 0.94 - hops * 0.02) * 1000) / 1000,
        hops,
        path: [...aliasPathStrings(path), RELATION_LABEL[candidate.relation], candidate.object, '≠', triple.object],
        reason: 'multi_hop',
      });
    }
  }
}

interface InversePair {
  factId: string;
  other: string;
  candidateOther: string;
}

/**
 * 上下级逆关系：命中条件共享同一个人。
 * - 候选“S 的上级是 O”(S reports_to O) 与事实“X 的下级是 S”(X manages S)：O 与 X 不同且非别名。
 * - 候选“S 的下级是 O”(S manages O) 与事实“O 的上级是 X”(O reports_to X)：S 与 X 不同且非别名。
 */
function findInversePair(candidate: FactTriple, triple: FactTriple): InversePair | undefined {
  if (candidate.relation === 'reports_to' && triple.relation === 'manages') {
    if (entityKey(triple.object) !== entityKey(candidate.subject)) return undefined;
    return { factId: triple.factId, other: triple.subject, candidateOther: candidate.object };
  }
  if (candidate.relation === 'manages' && triple.relation === 'reports_to') {
    if (entityKey(triple.subject) !== entityKey(candidate.object)) return undefined;
    return { factId: triple.factId, other: triple.object, candidateOther: candidate.subject };
  }
  return undefined;
}

function rememberInverseHits(
  candidate: FactTriple,
  entries: { fact: MemoryFact; triples: FactTriple[] }[],
  graph: Map<string, AliasEdge[]>,
  remember: (hit: MultiHopHit) => void,
): void {
  if (!INVERSE[candidate.relation]) return;
  for (const { fact, triples } of entries) {
    for (const triple of triples) {
      const pair = findInversePair(candidate, triple);
      if (!pair || sameValue(pair.candidateOther, pair.other)) continue;
      if (findAliasPath(graph, entityKey(pair.candidateOther), entityKey(pair.other), pair.candidateOther, 2)) continue;
      remember({
        factId: fact.id,
        score: 0.94,
        hops: 2,
        path: [candidate.subject, RELATION_LABEL[candidate.relation], candidate.object, '≠', pair.other],
        reason: 'multi_hop',
      });
    }
  }
}

export function multiHopConflictView(hit: MultiHopHit): MemoryCandidateConflict {
  return { factId: hit.factId, score: hit.score, reason: hit.reason, path: hit.path, hops: hit.hops };
}
