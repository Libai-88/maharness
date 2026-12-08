import { describe, expect, it } from 'vitest';
import { approvalOwnerLabel } from '../approval-owner';

describe('审批卡归属', () => {
  it('优先显示进程内委派来源，其次才回退到子运行', () => {
    expect(approvalOwnerLabel({ approvalSource: 'subagent', parentRunId: 'p1' })).toBe('子代理 · ');
    expect(approvalOwnerLabel({ approvalSource: 'parallel' })).toBe('并行子任务 · ');
    expect(approvalOwnerLabel({ parentRunId: 'p1' })).toBe('子运行 · ');
    expect(approvalOwnerLabel({})).toBe('');
  });
});
