/**
 * SkillOpt-lite 的纯函数：提示词、候选解析、有界编辑校验。
 * 训练脚本负责 rollout 与验证门；这里不碰模型、不碰文件。
 */
import { estimateTokens } from '../../kernel/tokens';

export type Trial = { passed: number; total: number; failures: string[] };

export function buildOptimizerPrompt(input: {
  skill: string;
  task: string;
  taskPrompt: string;
  baseline: Trial;
  maxTokens: number;
}): string {
  return [
    '你在训练一个 Agent 技能（SKILL.md）。技能是给模型看的操作手册，不是代码。',
    '只允许有界编辑：最多改 3 行 / 增删 3 行，保留 frontmatter 的 name，正文不超过 token 上限。',
    '目标：让下面的任务在同一模型、同一预算下更稳定地通过；不要写针对题面的答案，不要增加新工具。',
    `任务：${input.task}`,
    `题面：${input.taskPrompt}`,
    `基线：${input.baseline.passed}/${input.baseline.total} 通过；失败原因：${input.baseline.failures.join('；') || '无'}`,
    `正文上限：${input.maxTokens} tokens`,
    '现有技能全文：',
    input.skill,
    '',
    '输出严格 JSON：{"skill":"<完整 SKILL.md 文本>","reason":"<一句话说明改了什么>"}。不要输出其它字段或代码块围栏。',
  ].join('\n');
}

export function parseCandidate(text: string): { skill: string; reason: string } | undefined {
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const raw = fenced?.[1] ?? text;
  const start = raw.indexOf('{');
  const end = raw.lastIndexOf('}');
  if (start < 0 || end <= start) return undefined;
  try {
    const parsed = JSON.parse(raw.slice(start, end + 1)) as { skill?: unknown; reason?: unknown };
    if (typeof parsed.skill !== 'string' || !parsed.skill.trim()) return undefined;
    return { skill: parsed.skill, reason: typeof parsed.reason === 'string' ? parsed.reason : '' };
  } catch {
    return undefined;
  }
}

/** 行级有界编辑：新增/删除/修改都按「变更行」计。 */
export function countChangedLines(before: string, after: string): number {
  const a = before.split('\n');
  const b = after.split('\n');
  const setA = new Set(a);
  const setB = new Set(b);
  const added = b.filter((line) => !setA.has(line)).length;
  const removed = a.filter((line) => !setB.has(line)).length;
  return added + removed;
}

export function validateCandidate(input: { before: string; after: string; maxTokens?: number; maxChangedLines?: number }): {
  ok: boolean;
  reason?: string;
  changedLines: number;
  tokens: number;
} {
  const maxTokens = input.maxTokens ?? 2000;
  const maxChangedLines = input.maxChangedLines ?? 6;
  const tokens = estimateTokens(input.after);
  const changedLines = countChangedLines(input.before, input.after);
  if (!input.after.includes('---')) return { ok: false, reason: '缺少 frontmatter', changedLines, tokens };
  const beforeName = input.before.match(/^name:\s*(.+)$/m)?.[1]?.trim();
  const afterName = input.after.match(/^name:\s*(.+)$/m)?.[1]?.trim();
  if (!beforeName || beforeName !== afterName) return { ok: false, reason: 'frontmatter name 被改动', changedLines, tokens };
  if (tokens > maxTokens) return { ok: false, reason: `正文 ${tokens} tokens 超过上限 ${maxTokens}`, changedLines, tokens };
  if (changedLines > maxChangedLines)
    return { ok: false, reason: `改动 ${changedLines} 行，超过上限 ${maxChangedLines}`, changedLines, tokens };
  return { ok: true, changedLines, tokens };
}

export function skillName(markdown: string, fallback: string): string {
  return markdown.match(/^name:\s*(.+)$/m)?.[1]?.trim() || fallback;
}
