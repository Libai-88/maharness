/** 只读工具并行判定：与预检解耦，避免把并行策略塞进工具预检主流程。 */
import type { ToolDef } from '../../kernel/plugin-api';
import type { ToolCallOutcome } from './agent-tool-preflight';

/** 可安全并行的只读工具：无审批判定、无嵌套调用、无动态副作用分类。 */
export function isParallelReadDef(tool: ToolDef): boolean {
  if (tool.sideEffect !== 'read') return false;
  if ((tool as { parallelSafe?: boolean }).parallelSafe === false) return false;
  if (tool.classifySideEffect || tool.assessApproval || tool.approval || tool.risk === 'high') return false;
  if (tool.invokesTools || tool.delegates) return false;
  return !['manage_tools', 'ask_user', 'request_secret'].includes(tool.name);
}

/** 通过预检后仍满足并行条件的只读调用；任何审批/委派/副作用改写都退回串行。 */
export function isParallelSafeRead(outcome: ToolCallOutcome): outcome is Extract<ToolCallOutcome, { kind: 'ready' }> {
  return (
    outcome.kind === 'ready' &&
    outcome.effectiveSideEffect === 'read' &&
    !outcome.managedDelegation &&
    !outcome.forceApproval &&
    isParallelReadDef(outcome.tool)
  );
}
