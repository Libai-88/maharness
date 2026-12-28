// ui/src/components/settings/memory/memory-candidate-format.ts —— 记忆候选标签与冲突事实展示。
import type {
  MemoryCandidateConflictWire,
  MemoryCandidateKindWire,
  MemoryCandidateStatusWire,
  MemoryExtractorMethodWire,
  MemoryFactWire,
  MemorySourceWire,
} from '@/generated/contracts';

type MemoryCandidateConflictReason = MemoryCandidateConflictWire['reason'];

export const EXTRACTOR_LABELS: Record<MemoryExtractorMethodWire, string> = {
  rule: '规则抽取',
  llm: 'LLM 抽取',
  'rule-fallback': '规则降级',
};

export type CandidateStatusFilter = MemoryCandidateStatusWire | 'all';

export const CANDIDATE_STATUS_LABELS: Record<CandidateStatusFilter, string> = {
  all: '全部状态',
  pending: '待审',
  promoted: '已晋升',
  rejected: '已拒绝',
  duplicate: '重复合并',
  expired: '已过期',
};

export const CANDIDATE_STATUS_VARIANTS: Record<MemoryCandidateStatusWire, 'default' | 'secondary' | 'destructive' | 'outline'> = {
  pending: 'outline',
  promoted: 'default',
  rejected: 'destructive',
  duplicate: 'secondary',
  expired: 'outline',
};

export const CANDIDATE_KIND_LABELS: Record<MemoryCandidateKindWire, string> = {
  preference: '偏好',
  constraint: '约束',
  decision: '决策',
  identity: '身份',
  fact: '事实',
  lesson: '经验',
  other: '其他',
};

export const CANDIDATE_SOURCE_LABELS: Record<MemorySourceWire, string> = {
  user: '用户',
  agent: '助手',
  tool: '工具',
  import: '导入',
  system: '系统',
};

export const CONFLICT_REASON_LABELS: Record<MemoryCandidateConflictReason, string> = {
  negation: '否定矛盾',
  antonym: '语义相反',
  value_mismatch: '取值不同',
  multi_hop: '多跳矛盾',
};

export function conflictFactLabel(facts: MemoryFactWire[], factId: string): string {
  const found = facts.find((fact) => fact.id === factId);
  return found ? `「${found.text.length > 36 ? `${found.text.slice(0, 36)}…` : found.text}」` : `记忆 ${factId.slice(0, 8)}`;
}
