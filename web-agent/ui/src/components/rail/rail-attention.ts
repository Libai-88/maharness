export type RailAttentionKind = 'approval' | 'failed' | 'running';

export interface RailAttention {
  kind: RailAttentionKind;
  updatedAt: number;
  runId: string;
}

export interface RailRunLike {
  id: string;
  sessionId: string;
  parentId?: string;
  status: string;
  updatedAt: number;
}

const ATTENTION_RANK: Record<RailAttentionKind, number> = { approval: 3, failed: 2, running: 1 };

/** run 状态 → 侧栏提示；完成/停止等不打扰用户的状态返回 null。 */
export function attentionKindOfStatus(status: string): RailAttentionKind | null {
  if (status === 'waiting_approval') return 'approval';
  if (status === 'failed' || status === 'interrupted') return 'failed';
  if (status === 'running' || status === 'queued' || status === 'stopping') return 'running';
  return null;
}

/**
 * 每个会话只看最近一次根任务（子任务不单独提示），避免旧失败一直挂着。
 * 相同 updatedAt 时保留先出现的行。
 */
export function attentionOfRuns(runs: RailRunLike[]): Record<string, RailAttention> {
  const latest = new Map<string, RailRunLike>();
  for (const run of runs) {
    if (run.parentId) continue;
    const previous = latest.get(run.sessionId);
    if (!previous || run.updatedAt > previous.updatedAt) latest.set(run.sessionId, run);
  }
  const attention: Record<string, RailAttention> = {};
  for (const [sessionId, run] of latest) {
    const kind = attentionKindOfStatus(run.status);
    if (kind) attention[sessionId] = { kind, updatedAt: run.updatedAt, runId: run.id };
  }
  return attention;
}

export function attentionLabel(kind: RailAttentionKind): string {
  return kind === 'approval' ? '等待审批' : kind === 'failed' ? '需要检查' : '运行中';
}

/** 真正需要用户处理的只有审批与失败/中断；运行中只作提示。 */
export function needsAttention(kind: RailAttentionKind | undefined): boolean {
  return kind === 'approval' || kind === 'failed';
}

export function attentionRank(kind: RailAttentionKind): number {
  return ATTENTION_RANK[kind];
}
