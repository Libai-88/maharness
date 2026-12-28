// core/rules/audit.ts —— 规则命中审计、精简建议与跨工作区继承预览（对标 Claude Code CLAUDE.md / Cursor rules）。
import type { RuleResolution } from '../../kernel/plugin-api';

export interface RuleSource {
  scope: 'global' | 'project';
  label: string;
  file: string;
  exists: boolean;
  chars: number;
  mtimeMs: number;
  priority: number;
  trust: 'user';
  contentHash: string;
}

export interface RuleSourceUsage {
  injections: number;
  lastInjectedAt?: number;
}

export interface RuleAuditItem {
  scope: RuleSource['scope'];
  label: string;
  file: string;
  exists: boolean;
  active: boolean;
  chars: number;
  estimatedTokens: number;
  injections: number;
  lastInjectedAt?: number;
  duplicateOf?: string;
  flags: ('duplicate' | 'oversized' | 'stale' | 'empty')[];
  advice?: string;
}

export interface RuleAudit {
  totalSources: number;
  activeSources: number;
  totalChars: number;
  estimatedTokens: number;
  items: RuleAuditItem[];
  suggestions: string[];
}

const OVERSIZED_CHARS = 2000;
const STALE_MS = 30 * 24 * 60 * 60 * 1000;

function ruleId(source: Pick<RuleSource, 'scope' | 'label' | 'contentHash'>): string {
  return `rules:${source.scope}:${source.label}:${source.contentHash.slice(0, 8)}`;
}

function adviceFor(flags: RuleAuditItem['flags']): string | undefined {
  if (flags.includes('duplicate')) return '与其他规则文件内容重复，可删除低优先级副本，仅保留一份事实源';
  if (flags.includes('oversized')) return `超过 ${OVERSIZED_CHARS} 字符，建议拆分为主题规则或压缩为要点`;
  if (flags.includes('empty')) return '空规则文件，可删除或补充内容';
  if (flags.includes('stale')) return '超过 30 天未更新且未见内容变化，复核是否仍然有效';
  return undefined;
}

function classify(
  source: RuleSource,
  active: boolean,
  injections: number,
  duplicateOf: string | undefined,
  now: number,
): RuleAuditItem['flags'] {
  const flags: RuleAuditItem['flags'] = [];
  if (duplicateOf) flags.push('duplicate');
  if (source.exists && source.chars > OVERSIZED_CHARS) flags.push('oversized');
  if (source.exists && active && injections > 0 && now - source.mtimeMs > STALE_MS) flags.push('stale');
  if (source.exists && source.chars === 0) flags.push('empty');
  return flags;
}

function buildItem(
  source: RuleSource,
  appliedIds: Set<string>,
  duplicates: Map<string, string>,
  usage: Record<string, RuleSourceUsage>,
  now: number,
): RuleAuditItem {
  const id = ruleId(source);
  const active = appliedIds.has(id);
  const stat = usage[source.file] ?? { injections: 0 };
  const duplicateOf = duplicates.get(id);
  const flags = classify(source, active, stat.injections, duplicateOf, now);
  const advice = adviceFor(flags);
  return {
    scope: source.scope,
    label: source.label,
    file: source.file,
    exists: source.exists,
    active,
    chars: source.chars,
    estimatedTokens: Math.ceil(source.chars / 4),
    injections: stat.injections,
    ...(stat.lastInjectedAt ? { lastInjectedAt: stat.lastInjectedAt } : {}),
    ...(duplicateOf ? { duplicateOf } : {}),
    flags,
    ...(advice ? { advice } : {}),
  };
}

function buildSuggestions(items: RuleAuditItem[], totalChars: number): string[] {
  const suggestions: string[] = [];
  const dup = items.filter((item) => item.flags.includes('duplicate')).length;
  const big = items.filter((item) => item.flags.includes('oversized')).length;
  if (dup > 0) suggestions.push(`发现 ${dup} 个重复规则来源，建议合并为单一事实源`);
  if (big > 0) suggestions.push(`发现 ${big} 个超长规则文件，建议拆分或精简以降低每轮上下文成本`);
  if (totalChars > 8000) suggestions.push(`规则总字符 ${totalChars}，已占用较多上下文，建议按任务域拆分`);
  return suggestions.length > 0 ? suggestions : ['规则集精简，无需调整'];
}

/** 记录一次成功注入：只对 resolution.applied 中真正生效的来源累加命中计数。 */
export function recordRuleInjections(
  sources: readonly RuleSource[],
  resolution: RuleResolution,
  usage: Record<string, RuleSourceUsage>,
  now = Date.now(),
): void {
  const applied = new Set(resolution.applied.map((descriptor) => descriptor.id));
  for (const source of sources) {
    if (!applied.has(ruleId(source))) continue;
    const prev = usage[source.file];
    usage[source.file] = { injections: (prev?.injections ?? 0) + 1, lastInjectedAt: now };
  }
}

/** list_rules 工具返回体：生效来源 + 策略 + 审计建议。 */
export function buildRulesListData(input: {
  sources: readonly RuleSource[];
  promptChars: number;
  policy: unknown;
  errors: string[];
  resolution: RuleResolution;
  usage: Record<string, RuleSourceUsage>;
}) {
  return {
    sources: input.sources.filter((source) => source.exists),
    promptChars: input.promptChars,
    policy: input.policy,
    errors: input.errors,
    resolution: input.resolution,
    audit: auditRules(input.sources, input.resolution, input.usage),
  };
}

/** 纯函数审计：重复来源由 resolution 给出，超长/长期未注入/空文件按阈值标记并给精简建议。 */
export function auditRules(
  sources: readonly RuleSource[],
  resolution: RuleResolution,
  usage: Record<string, RuleSourceUsage> = {},
  now = Date.now(),
): RuleAudit {
  const duplicates = new Map<string, string>();
  for (const conflict of resolution.conflicts) {
    if (conflict.reason === 'same_content_duplicate') duplicates.set(conflict.right, conflict.left);
  }
  const appliedIds = new Set(resolution.applied.map((descriptor) => descriptor.id));
  const items = sources.map((source) => buildItem(source, appliedIds, duplicates, usage, now));
  const totalChars = items.filter((item) => item.active).reduce((sum, item) => sum + item.chars, 0);
  return {
    totalSources: items.length,
    activeSources: items.filter((item) => item.active).length,
    totalChars,
    estimatedTokens: Math.ceil(totalChars / 4),
    items,
    suggestions: buildSuggestions(items, totalChars),
  };
}
