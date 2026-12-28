/**
 * 多源事实核验 research_verify（对标 Perplexica 多源聚合与检索增强事实核查）：
 * 查询变体扩展 → 跨域名独立源选择 → 限速抓取正文 → 句子级证据抽取与正反立场启发式判定
 * → 一致性评分与 verdict（corroborated 强制 ≥2 独立域且支持率 ≥0.7）。
 * 纯本地确定性计算、不强制调用 LLM；结果显式标注 deterministic-heuristic 方法边界。
 */

import { dedupeAndRankSearch, domainOf, type RankedSearchResult } from './quality';

export interface VerifyDeps {
  search: (query: string, max: number) => Promise<Array<{ title: string; url: string; snippet: string }>>;
  fetchText: (url: string, signal?: AbortSignal) => Promise<string>;
  signal?: AbortSignal;
}

export interface EvidenceSource {
  url: string;
  domain: string;
  title: string;
  score: number;
  stance: 'support' | 'refute' | 'neutral';
  evidence: string[];
  reason?: string;
}

export interface VerifyResult {
  ok: true;
  claim: string;
  verdict: 'corroborated' | 'contested' | 'insufficient';
  consensusScore: number;
  method: 'deterministic-heuristic';
  independentDomains: number;
  supportCount: number;
  refuteCount: number;
  neutralCount: number;
  supportRatio: number;
  queries: string[];
  sources: EvidenceSource[];
  citations: string[];
  limitations: string;
}

const REFUTE_MARKERS =
  /(并非|并不是|不是真的|并未|没有证据|谣言|辟谣|不实|说法不实|属于谣言|系谣言|不成立|错误说法|已被否认|官方否认|反驳|未发生|低于|下降|减少|下跌|false claim|not true|refuted|debunked|no evidence|did not|has not|never happened)/i;

function queryVariants(claim: string): string[] {
  const clean = claim.trim().replace(/\s+/g, ' ');
  const words = clean.match(/[A-Za-z0-9_.-]{3,}|[\u4e00-\u9fff]{2,8}/g) ?? [];
  const core = words
    .filter((w) => !['的是', '是否', '真的', '据说', '什么', '为什么', 'the', 'and', 'for', 'that'].includes(w))
    .slice(0, 8);
  const variants = [clean];
  if (core.length >= 2) variants.push(core.slice(0, 5).join(' '));
  if (clean.length >= 8 && core.length >= 3) variants.push(`${core.slice(0, 3).join(' ')} 官方`);
  return [...new Set(variants)].slice(0, 3);
}

function sentenceSplit(text: string): string[] {
  return text
    .split(/(?<=[。！？!?；;])\s*|\n+/)
    .map((s) => s.replace(/\s+/g, ' ').trim())
    .filter((s) => s.length >= 14 && s.length <= 360);
}

function overlapScore(sentence: string, claimTerms: string[]): number {
  const lower = sentence.toLowerCase();
  return claimTerms.reduce((sum, term) => sum + (lower.includes(term) ? (term.length >= 4 ? 2 : 1) : 0), 0);
}

function claimNumbers(claim: string): string[] {
  return (claim.match(/\d+(?:\.\d+)?(?:%|亿|万|个|倍)?/g) ?? []).map((s) => s.replace(/\.0$/, ''));
}

function hasNumericContradiction(claim: string, sentence: string): boolean {
  const nums = claimNumbers(claim).filter((n) => n !== '0' && !/^\d{4}$/.test(n));
  if (!nums.length || !REFUTE_MARKERS.test(sentence)) return false;
  // 含否定/辟谣词且数字不一致（如原文说「下降 30%」而命题称「增长 50%」）
  const refuteClause = sentence.split(/[，,。]/).find((clause) => REFUTE_MARKERS.test(clause)) ?? sentence;
  const clauseNums = (refuteClause.match(/\d+(?:\.\d+)?/g) ?? []).map((s) => s.replace(/\.0$/, ''));
  return clauseNums.length > 0 && nums.every((n) => !clauseNums.includes(n.replace(/[%亿万倍]/g, '')));
}

export function classifyStance(claim: string, sentence: string): EvidenceSource['stance'] {
  const clean = sentence.replace(/(不仅如此|毫无疑问|不可否认的是)/g, '');
  if (hasNumericContradiction(claim, clean)) return 'refute';
  if (REFUTE_MARKERS.test(clean)) return 'refute';
  const claimTerms = (claim.toLowerCase().match(/[a-z0-9]{3,}|[\u4e00-\u9fff]{2,6}/g) ?? []).filter((t) => t.length >= 2);
  return overlapScore(clean, claimTerms) >= 2 ? 'support' : 'neutral';
}

function extractEvidence(text: string, claim: string): { sentences: string[]; stance: EvidenceSource['stance'] } {
  const claimTerms = [...new Set(claim.toLowerCase().match(/[a-z0-9]{3,}|[\u4e00-\u9fff]{2,5}/g) ?? [])];
  const ranked = sentenceSplit(text)
    .map((s) => ({ s, score: overlapScore(s, claimTerms) }))
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score);
  const top = ranked.slice(0, 3).map((x) => x.s);
  if (!top.length) return { sentences: [], stance: 'neutral' };
  const stances = top.map((s) => classifyStance(claim, s));
  const refutes = stances.filter((s) => s === 'refute').length;
  const supports = stances.filter((s) => s === 'support').length;
  const stance: EvidenceSource['stance'] = refutes > supports ? 'refute' : supports > 0 ? 'support' : 'neutral';
  return { sentences: top, stance };
}

function computeVerdict(sources: EvidenceSource[]): {
  verdict: VerifyResult['verdict'];
  consensusScore: number;
  supportCount: number;
  refuteCount: number;
  neutralCount: number;
  supportRatio: number;
} {
  const supportCount = sources.filter((s) => s.stance === 'support').length;
  const refuteCount = sources.filter((s) => s.stance === 'refute').length;
  const neutralCount = sources.filter((s) => s.stance === 'neutral').length;
  const polarityTotal = supportCount + refuteCount;
  const supportRatio = polarityTotal ? supportCount / polarityTotal : 0;
  const corroborated = supportCount >= 2 && supportRatio >= 0.7 && refuteCount === 0;
  const contested = refuteCount > 0 || supportCount >= 2;
  const verdict: VerifyResult['verdict'] = corroborated ? 'corroborated' : contested ? 'contested' : 'insufficient';
  const consensusScore = corroborated
    ? Math.min(100, Math.round(65 + supportRatio * 25 + Math.min(supportCount, 5) * 2))
    : Math.max(0, Math.min(59, Math.round(supportCount * 18 + Math.min(sources.length, 4) * 3 - refuteCount * 22)));
  return { verdict, consensusScore, supportCount, refuteCount, neutralCount, supportRatio: Number(supportRatio.toFixed(3)) };
}

function formatCitations(sources: EvidenceSource[]): string[] {
  return sources.map(
    (s, i) => `[${i + 1}] ${s.title || s.domain}（${s.stance === 'support' ? '支持' : s.stance === 'refute' ? '反驳' : '中立'}）— ${s.url}`,
  );
}

/** 选择跨独立域名的候选源（同源转载不视为独立证实） */
export function selectIndependentSources(candidates: RankedSearchResult[], maxSources: number): RankedSearchResult[] {
  const byDomain = new Map<string, RankedSearchResult>();
  for (const item of candidates) {
    if (!byDomain.has(item.domain)) byDomain.set(item.domain, item);
  }
  return [...byDomain.values()].slice(0, maxSources);
}

export async function verifyClaim(input: { claim: string; maxSources?: number }, deps: VerifyDeps): Promise<VerifyResult> {
  const claim = input.claim.trim();
  const maxSources = Math.min(6, Math.max(2, Math.trunc(Number(input.maxSources) || 4)));
  const queries = queryVariants(claim);
  const settled = await Promise.allSettled(queries.map((q) => deps.search(q, 6)));
  const merged = settled.flatMap((r) => (r.status === 'fulfilled' ? r.value : []));
  const ranked = dedupeAndRankSearch(claim, merged, { limit: 18, maxPerDomain: 1 });
  const chosen = selectIndependentSources(ranked, maxSources);

  const sources: EvidenceSource[] = [];
  let cursor = 0;
  const worker = async (): Promise<void> => {
    for (;;) {
      const index = cursor++;
      if (index >= chosen.length) return;
      const item = chosen[index]!;
      try {
        const text = await deps.fetchText(item.url, deps.signal);
        const { sentences, stance } = extractEvidence(text.slice(0, 120_000), claim);
        // 正文未出现任何相关句子属于无关来源，不计入立场投票样本，避免稀释或伪造共识
        if (sentences.length) {
          sources.push({ url: item.url, domain: domainOf(item.url), title: item.title, score: item.score, stance, evidence: sentences });
        }
      } catch {
        // 抓取失败的源不计入独立证实样本，避免未读原文仅凭摘要投票造成假证实
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(3, Math.max(1, chosen.length)) }, () => worker()));
  sources.sort((a, b) => b.score - a.score);
  const counts = computeVerdict(sources);
  return {
    ok: true,
    claim,
    ...counts,
    method: 'deterministic-heuristic',
    independentDomains: new Set(sources.map((s) => s.domain)).size,
    queries,
    sources,
    citations: formatCitations(sources),
    limitations:
      '本结果为本地确定性词项重叠与立场启发式核验（非 LLM 语义阅读），neutral 表示已抓取正文但未检出直接立场；关键结论请结合 evidence 原句与引用人工复核。',
  };
}
