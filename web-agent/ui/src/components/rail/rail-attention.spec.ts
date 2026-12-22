import { describe, expect, it } from 'vitest';
import { attentionKindOfStatus, attentionLabel, attentionOfRuns, attentionRank, needsAttention, type RailRunLike } from './rail-attention';

describe('侧栏跨会话注意力', () => {
  it('每个会话只看最近一次根任务，子任务不单独提示', () => {
    const runs: RailRunLike[] = [
      { id: 'r-old-failed', sessionId: 's1', status: 'failed', updatedAt: 100 },
      { id: 'r-new-done', sessionId: 's1', status: 'completed', updatedAt: 200 },
      { id: 'r-approval', sessionId: 's2', status: 'waiting_approval', updatedAt: 150 },
      { id: 'r-child', sessionId: 's3', parentId: 'parent', status: 'failed', updatedAt: 300 },
      { id: 'r-running', sessionId: 's4', status: 'running', updatedAt: 50 },
      { id: 'r-interrupted', sessionId: 's5', status: 'interrupted', updatedAt: 60 },
    ];
    const attention = attentionOfRuns(runs);
    expect(attention.s1).toBeUndefined();
    expect(attention.s2).toEqual({ kind: 'approval', updatedAt: 150, runId: 'r-approval' });
    expect(attention.s3).toBeUndefined();
    expect(attention.s4?.kind).toBe('running');
    expect(attention.s5?.kind).toBe('failed');
  });

  it('状态映射与文案稳定，运行中不计入需要我处理', () => {
    expect(attentionKindOfStatus('waiting_approval')).toBe('approval');
    expect(attentionKindOfStatus('failed')).toBe('failed');
    expect(attentionKindOfStatus('interrupted')).toBe('failed');
    expect(attentionKindOfStatus('running')).toBe('running');
    expect(attentionKindOfStatus('completed')).toBeNull();
    expect(attentionLabel('approval')).toBe('等待审批');
    expect(attentionLabel('failed')).toBe('需要检查');
    expect(attentionLabel('running')).toBe('运行中');
    expect(needsAttention('approval')).toBe(true);
    expect(needsAttention('failed')).toBe(true);
    expect(needsAttention('running')).toBe(false);
    expect(needsAttention(undefined)).toBe(false);
    expect(attentionRank('approval')).toBeGreaterThan(attentionRank('failed'));
    expect(attentionRank('failed')).toBeGreaterThan(attentionRank('running'));
  });
});
