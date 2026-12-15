import type { ToolContext } from '../../kernel/plugin-api';

/** handler 侧二次审批门；完全访问模式直接放行，其余模式保留原有批准/策略授权判定。 */
export function handlerNeedsApproval(tctx: ToolContext, needsApproval: boolean): boolean {
  return needsApproval && tctx.authorization?.approval !== 'unrestricted' && !tctx.approved && !tctx.policyApproved;
}
