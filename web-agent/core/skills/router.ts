import { contentWords, bigramSet, dice } from '../../kernel/core-sdk/runtime';
import { cosineSimilarity } from '../../kernel/core-sdk/content';

export interface SkillRouteEntry {
  name: string;
  description: string;
  triggers?: string[];
  appliesWhen?: string[];
  rejectWhen?: string[];
}

export interface SkillScore {
  name: string;
  score: number;
}

function compactText(text: string): string {
  return text.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
}

function phraseMatchBonus(list: string[] | undefined, qNorm: string, weight: number): number {
  let bonus = 0;
  const compactQuery = compactText(qNorm);
  for (const item of list ?? []) {
    const text = item.toLowerCase().trim();
    if (!text) continue;
    if (qNorm.includes(text) || (compactQuery && compactQuery.includes(compactText(text)))) bonus += weight;
  }
  return bonus;
}

/** 跨语言任务意图词表：中文提问也能命中英文技能名/描述，弥补非原生模型改写查询的损失。 */
const QUERY_EXPANSIONS: Record<string, string[]> = {
  插件: ['plugin', 'capability'],
  技能: ['skill', 'authoring'],
  论文: ['paper', 'academic'],
  文献: ['literature', 'review', 'paper'],
  综述: ['review', 'literature'],
  写作: ['write', 'writing', 'authoring'],
  审查: ['review', 'reviewer'],
  审稿: ['review', 'reviewer'],
  幻灯片: ['slides', 'ppt', 'presentation'],
  演示: ['slides', 'presentation'],
  表格: ['sheet', 'spreadsheet', 'excel'],
  文档: ['doc', 'document', 'word'],
  测试: ['test', 'testing'],
  修复: ['fix', 'debug'],
  调试: ['debug', 'fix'],
  安全: ['security', 'audit'],
  调研: ['research', 'deep-research'],
  研究: ['research'],
  计划: ['plan', 'planning'],
  总结: ['summary', 'rollup'],
  知识: ['wiki', 'knowledge'],
  记忆: ['memory', 'save'],
  视频: ['video', 'remotion'],
  数据: ['data', 'analysis'],
  分析: ['analysis', 'analyze'],
  实验: ['experiment', 'research'],
  画图: ['plot', 'figure', 'chart'],
  图表: ['plot', 'chart', 'figure'],
};

function queryTokens(query: string): Set<string> {
  const tokens = new Set<string>();
  for (const part of query.toLowerCase().split(/[^\p{L}\p{N}]+/u)) {
    if (part.length <= 1) continue;
    tokens.add(part);
    if (/\p{Script=Han}/u.test(part)) {
      for (let i = 0; i < part.length - 1; i++) tokens.add(part.slice(i, i + 2));
    }
    for (const [zh, en] of Object.entries(QUERY_EXPANSIONS)) {
      if (part.includes(zh)) for (const word of en) tokens.add(word);
    }
  }
  for (const [zh, en] of Object.entries(QUERY_EXPANSIONS)) {
    if (!query.includes(zh)) continue;
    for (const word of en) tokens.add(word);
  }
  return tokens;
}

function keywordHitBonus(qWords: Set<string>, hay: string): number {
  let bonus = 0;
  for (const word of qWords) if (word.length > 1 && hay.includes(word)) bonus += 0.15;
  return Math.min(bonus, 1.5);
}

/**
 * 技能路由打分：描述是基础，triggers 是显式意图，appliesWhen 是适用条件，
 * rejectWhen 是一票否决的负向条件。保持纯函数，索引注入与离线评测共用同一套逻辑。
 */
export function scoreSkillEntries(
  entries: SkillRouteEntry[],
  query: string,
  opts: {
    queryVector?: number[];
    vectors?: Map<string, number[]>;
  } = {},
): SkillScore[] {
  const qNorm = query.replace(/\s+/g, ' ').trim().toLowerCase();
  if (!qNorm) return entries.map((entry) => ({ name: entry.name, score: 0 }));
  const qWords = queryTokens(qNorm);
  const qBi = bigramSet(contentWords(qNorm));
  const qVector = opts.queryVector;
  return entries
    .map((entry) => {
      const hay = [
        entry.name,
        entry.name.replace(/[-_]+/g, ' '),
        entry.description,
        ...(entry.triggers ?? []),
        ...(entry.appliesWhen ?? []),
      ]
        .join(' ')
        .toLowerCase();
      const vector = opts.vectors?.get(entry.name);
      const semantic = qVector?.length && vector?.length === qVector.length ? Math.max(0, cosineSimilarity(qVector, vector)) : 0;
      let score = semantic * 1.2 + dice(qBi, bigramSet(contentWords(hay)));
      score += keywordHitBonus(qWords, hay);
      if (hay.includes(qNorm) || (compactText(qNorm) && compactText(hay).includes(compactText(qNorm)))) score += 0.5;
      score += phraseMatchBonus(entry.triggers, qNorm, 0.35);
      score += phraseMatchBonus(entry.appliesWhen, qNorm, 0.2);
      score -= phraseMatchBonus(entry.rejectWhen, qNorm, 0.8);
      return { name: entry.name, score };
    })
    .sort((a, b) => b.score - a.score);
}

export function topSkills(scores: SkillScore[], limit: number): SkillScore[] {
  return scores.filter((score) => score.score > 0).slice(0, Math.max(1, limit));
}
