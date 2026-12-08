/** 审批卡归属前缀：进程内委派优先，其次才是持久化子运行。 */
export function approvalOwnerLabel(approval: { approvalSource?: 'subagent' | 'parallel'; parentRunId?: string }): string {
  if (approval.approvalSource === 'subagent') return '子代理 · ';
  if (approval.approvalSource === 'parallel') return '并行子任务 · ';
  return approval.parentRunId ? '子运行 · ' : '';
}
