import { inspectMemoryText } from './privacy';
import type { MemoryCandidateKind } from './governance-types';

export interface ExtractedMemory {
  text: string;
  kind: MemoryCandidateKind;
  source: 'user';
  score: number;
  confidence: number;
}

export interface ExtractScanResult {
  items: ExtractedMemory[];
  skipped: { reason: string; excerpt?: string }[];
}

const COMMAND_PREFIX = /^(?:请|麻烦)?(?:你)?(?:帮我|给我)?(?:记住|记下来?|记录一下)[：:，,\s]*/;
const PREFERENCE = /(?:我|本人)?(?:很|比较|特别|一直|通常|一般|平时)?(?:喜欢|偏好|偏爱|爱用|习惯|倾向于|优先|不喜欢|讨厌|反感)/;
const CONSTRAINT = /(?:以后|永远|一直|每次|务必|必须|不要|别总|别|禁止|不能|不得|只能|统一|一律|禁止使用)/;
const IDENTITY =
  /(?:我叫|我的(?:名字|职业|生日|习惯|偏好|目标|计划|项目|女友|女朋友|男朋友|爸爸|妈妈|邮箱|城市|地址)|我(?:是|在|来自|住在|养了|正在|负责|出生于|今年\s*\d))/;
const DECISION = /(?:决定|确定用|改用|选择|采用|最终方案是|就定|以后都?用)/;
const DIRECTIVE = /^(?:用|使用|不要|别|必须|禁止|统一|一律|优先)/;
const QUESTION_ONLY = /(?:吗|呢|什么|怎么|为什么|如何|哪|多少|是否)[？?]?$/;
const HARD_BLOCK = /(?:^【(?:核心记忆|长期记忆|失败教训|自动)|^<memory|^\s*```)/;

function clip(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

function stripCodeAndInjection(raw: string): string {
  return raw
    .replace(/```[\s\S]*?```/g, ' ')
    .split('\n')
    .filter((line) => !HARD_BLOCK.test(line.trim()))
    .join('\n');
}

function splitCandidateSentences(content: string): string[] {
  const normalized = stripCodeAndInjection(content)
    .replace(/\r/g, '')
    .replace(/[ \t]+/g, ' ');
  return normalized
    .split(/(?<=[。！!？?；;])|\n+/)
    .map((part) => part.replace(/^\s*(?:[-*•]|\d{1,2}[.、)）])\s*/, '').trim())
    .filter(Boolean)
    .slice(0, 40);
}

const IMPLICIT_RULES: { test: (text: string) => boolean; kind: MemoryCandidateKind; score: number; confidence: number }[] = [
  { test: (text) => PREFERENCE.test(text) && /(?:我|本人)/.test(text), kind: 'preference', score: 0.88, confidence: 0.86 },
  { test: (text) => CONSTRAINT.test(text), kind: 'constraint', score: 0.86, confidence: 0.84 },
  { test: (text) => IDENTITY.test(text), kind: 'identity', score: 0.84, confidence: 0.82 },
  { test: (text) => DECISION.test(text), kind: 'decision', score: 0.83, confidence: 0.8 },
  { test: (text) => /(?:我|本人)(?:觉得|希望|想要|需要|同意|确认|不喜欢)/.test(text), kind: 'fact', score: 0.78, confidence: 0.76 },
  { test: (text) => DIRECTIVE.test(text) && text.length >= 8, kind: 'constraint', score: 0.82, confidence: 0.8 },
];

function explicitKind(text: string): MemoryCandidateKind {
  if (PREFERENCE.test(text)) return 'preference';
  return CONSTRAINT.test(text) ? 'constraint' : 'fact';
}

function classifyImplicit(text: string): ExtractedMemory | undefined {
  for (const rule of IMPLICIT_RULES) {
    if (rule.test(text)) return { text, kind: rule.kind, source: 'user', score: rule.score, confidence: rule.confidence };
  }
  return undefined;
}

function classify(text: string, explicit: boolean): ExtractedMemory | undefined {
  if (text.length < 4 || text.length > 240) return undefined;
  if (HARD_BLOCK.test(text) || text.startsWith('【')) return undefined;
  if (inspectMemoryText(text).sensitive) return undefined;
  const isQuestion = /[?？]$/.test(text) || QUESTION_ONLY.test(text.replace(/[。！!]$/, ''));
  if (isQuestion && !explicit) return undefined;
  if (explicit) return { text, kind: explicitKind(text), source: 'user', score: 0.95, confidence: 0.92 };
  return classifyImplicit(text);
}

/** 归一化记忆键：用于抽取去重与晋升查重（忽略大小写、空白、标点与“请记住”等命令前缀）。 */
export function normalizeMemoryKey(text: string): string {
  const stripped = text.trim().normalize('NFKC').replace(COMMAND_PREFIX, '').toLowerCase();
  return stripped.replace(/[^\p{L}\p{N}]+/gu, '');
}

/** 规则抽取器：确定性、零模型成本，只产出候选队列，不直接写入长期记忆。 */
export function extractMemoryCandidatesFromText(content: string): ExtractScanResult {
  const items: ExtractedMemory[] = [];
  const skipped: { reason: string; excerpt?: string }[] = [];
  const seen = new Set<string>();
  for (const sentence of splitCandidateSentences(content)) {
    const explicit = COMMAND_PREFIX.test(sentence);
    const body = sentence.replace(COMMAND_PREFIX, '').trim() || sentence.trim();
    const item = classify(body, explicit);
    if (!item) {
      if (sentence.length >= 4)
        skipped.push({ reason: inspectMemoryText(body).sensitive ? 'sensitive' : 'no-signal', excerpt: clip(body, 80) });
      continue;
    }
    const key = normalizeMemoryKey(item.text);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    items.push(item);
  }
  return { items, skipped };
}

/** 从对话历史中只取用户消息（忽略带 context.source 的注入消息）。 */
export function userMessageContents(messages: { role?: string; content?: string; context?: { source?: string } }[]): string[] {
  return messages
    .filter((m) => m.role === 'user' && typeof m.content === 'string' && m.content.trim() && !m.context?.source)
    .map((m) => m.content as string);
}
