/**
 * 上下文压缩关键事实保护（对标 Claude Code compaction 约束保持 + Cursor memory anchors）：
 * 在 LLM 摘要或兜底截断前确定性抽取硬约束、数值/端口/路径/错误码标识、明确决策，
 * 摘要后逐条核验覆盖度；遗漏项以幂等「【关键事实保全】」补丁段回填，保证关键事实零丢失。
 * 纯函数、不调用 LLM、不引入外部依赖。
 */

export interface FactSourceMessage {
  role: string;
  content?: unknown;
}

export interface FactRetentionReport {
  total: number;
  covered: number;
  missing: string[];
  rate: number;
}

export interface FactPreservationResult {
  text: string;
  factsTotal: number;
  factsMissingBefore: number;
  factsPatched: number;
  rateAfter: number;
}

const HARD_CONSTRAINT_RE = /(不要|禁止|严禁|必须|只能|不能|避免|务必|不得|仅允许|切勿|记住|do not|don't|never|must not|must be|only use)/i;
const DECISION_RE = /(决定|确定|选定|最终采用|定为|最终选择|定为|结论是|已确认|decided|final decision|we will use)/i;
const NUMERIC_FACT_RE =
  /(\d+(\.\d+)?\s*(%|端口|port|GB|GiB|MB|MiB|ms|秒|分钟|小时|tokens?|万|亿|元|块)|HTTP\s?[45]\d{2}|ERR_[A-Z0-9_]+|0x[0-9a-fA-F]{3,})/i;
const PATH_URL_RE =
  /(https?:\/\/[^\s，。；）)]+|[A-Za-z]:\\[^\s，。；]+|(?:^|[\s(（])\/(?:[\w.-]+\/)+[\w.-]+|[\w-]+\.(?:ts|tsx|js|py|json|md|ya?ml|ps1|sh|toml)\b)/i;

function messageText(content: unknown): string {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content
      .map((part) =>
        part && typeof part === 'object' && typeof (part as { text?: unknown }).text === 'string' ? (part as { text: string }).text : '',
      )
      .filter(Boolean)
      .join('\n');
  }
  return '';
}

function cleanSegment(raw: string): string {
  return raw
    .replace(/^\s*(?:[-*•]|\d+[.、)]|\[[ x]\])\s*/u, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function priorityOf(text: string, role: string): number {
  let score = 0;
  if (HARD_CONSTRAINT_RE.test(text)) score = Math.max(score, 100);
  if (DECISION_RE.test(text)) score = Math.max(score, 85);
  if (NUMERIC_FACT_RE.test(text)) score = Math.max(score, 72);
  if (PATH_URL_RE.test(text)) score = Math.max(score, 62);
  if (score > 0 && role === 'user') score += 6;
  return score;
}

/** 从对话消息中确定性抽取关键事实短句（按优先级排序，最多 maxFacts 条） */
export function extractKeyFacts(messages: FactSourceMessage[], opts: { maxFacts?: number } = {}): string[] {
  const maxFacts = Math.max(1, opts.maxFacts ?? 24);
  const seen = new Set<string>();
  const found: { text: string; score: number; index: number }[] = [];
  let index = 0;
  for (const message of messages) {
    if (message.role === 'assistant' || message.role === 'user' || message.role === 'tool') {
      const rawText = messageText(message.content);
      for (const part of rawText.split(/[\n。！？!?；;]+/)) {
        const text = cleanSegment(part);
        index++;
        if (text.length < 4 || text.length > 180) continue;
        if (text.startsWith('【关键事实保全】') || text.startsWith('【历史摘要】')) continue;
        const score = priorityOf(text, message.role);
        if (!score) continue;
        const key = text
          .toLowerCase()
          .replace(/[\s，,：:（）()「」『』]/g, '')
          .slice(0, 64);
        if (seen.has(key)) continue;
        seen.add(key);
        found.push({ text, score, index });
      }
    }
  }
  return found
    .sort((a, b) => b.score - a.score || b.index - a.index)
    .slice(0, maxFacts)
    .map((item) => item.text);
}

const STOP_TOKENS = new Set(['should', 'would', 'could', 'must', 'with', 'that', 'this', 'from', 'have', 'will', '不要', '必须', '禁止']);

function coreTokens(fact: string): { exact: string[]; soft: string[] } {
  const exact =
    fact.match(
      /\d+(?:\.\d+)*(?:%|:\d+)?|ERR_[A-Za-z0-9_]+|0x[0-9a-fA-F]+|[A-Za-z]:\\[^\s]+|[\w-]+\.(?:ts|tsx|js|py|json|md|ya?ml|ps1|sh)/gi,
    ) ?? [];
  const words = (fact.match(/[A-Za-z_][A-Za-z0-9_./-]{3,}/g) ?? []).filter((w) => !STOP_TOKENS.has(w.toLowerCase())).slice(0, 8);
  const chineseChunks = fact.match(/[\u4e00-\u9fff]{3,8}/g) ?? [];
  return {
    exact: [...new Set(exact.map((s) => s.toLowerCase()))],
    soft: [...new Set([...words.map((w) => w.toLowerCase()), ...chineseChunks.slice(0, 6)])],
  };
}

export function isFactCovered(fact: string, text: string): boolean {
  const compact = (s: string) => s.toLowerCase().replace(/\s+/g, '');
  if (compact(text).includes(compact(fact).slice(0, 20))) return true;
  const { exact, soft } = coreTokens(fact);
  const lower = text.toLowerCase();
  for (const token of exact) if (!lower.includes(token)) return false;
  if (!soft.length) return true;
  const hits = soft.filter((t) => lower.includes(t)).length;
  return hits / soft.length >= 0.6;
}

export function assessFactRetention(facts: string[], text: string): FactRetentionReport {
  const missing = facts.filter((fact) => !isFactCovered(fact, text));
  return {
    total: facts.length,
    covered: facts.length - missing.length,
    missing,
    rate: facts.length ? (facts.length - missing.length) / facts.length : 1,
  };
}

const FACT_SECTION_MARK = '【关键事实保全】';

function buildFactLines(facts: string[]): string[] {
  return facts.map((fact) => `- ${fact.replace(/\s+/g, ' ').trim()}`);
}

/**
 * 对 LLM 摘要执行事实覆盖核验，遗漏事实以幂等补丁段合并回填（重复调用不会重复堆叠段落）。
 */
export function enforceFactPreservation(
  summary: string,
  sourceMessages: FactSourceMessage[],
  opts: { maxPatchChars?: number } = {},
): FactPreservationResult {
  const facts = extractKeyFacts(sourceMessages);
  const before = assessFactRetention(facts, summary);
  const markIdx = summary.indexOf(FACT_SECTION_MARK);
  const body = markIdx >= 0 ? summary.slice(0, markIdx).trimEnd() : summary;
  const existingLines: string[] = [];
  if (markIdx >= 0) {
    for (const line of summary.slice(markIdx).split('\n').slice(1)) {
      const cleaned = line.trim();
      if (cleaned.startsWith('- ')) existingLines.push(cleaned.slice(2).trim());
    }
  }
  const maxPatch = opts.maxPatchChars ?? Number.POSITIVE_INFINITY;
  const fitted: string[] = [...existingLines];
  let used = FACT_SECTION_MARK.length + 2;
  for (const line of existingLines) used += line.replace(/\s+/g, ' ').trim().length + 4;
  let addedCount = 0;
  for (const line of before.missing) {
    const lineCost = line.replace(/\s+/g, ' ').trim().length + 4;
    if (used + lineCost > maxPatch) continue;
    used += lineCost;
    fitted.push(line);
    addedCount++;
  }
  const afterText = fitted.length ? `${body}\n\n${FACT_SECTION_MARK}\n${buildFactLines(fitted).join('\n')}` : body;
  const after = assessFactRetention(facts, afterText);
  return {
    text: afterText,
    factsTotal: facts.length,
    factsMissingBefore: before.missing.length,
    factsPatched: addedCount,
    rateAfter: after.rate,
  };
}

/** 截断兜底路径的关键事实锚点（按字符预算硬截断，保证落入 token 预算内） */
export function buildFactAnchorBlock(sourceMessages: FactSourceMessage[], maxChars = 900): string {
  if (maxChars < 60) return '';
  const facts = extractKeyFacts(sourceMessages, { maxFacts: 20 });
  if (!facts.length) return '';
  const header = `${FACT_SECTION_MARK}（截断前原文提取）\n`;
  const lines: string[] = [];
  let used = header.length;
  for (const line of buildFactLines(facts)) {
    if (used + line.length + 1 > maxChars) continue;
    lines.push(line);
    used += line.length + 1;
  }
  return lines.length ? `${header}${lines.join('\n')}` : '';
}
