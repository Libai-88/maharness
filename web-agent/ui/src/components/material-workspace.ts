/**
 * ui/src/components/material-workspace.ts —— 附件与当前会话工作区的一致性判断
 *
 * 从 AppView 的 handleUseMaterial 拆出：只有“会话已打开且工作区一致”才允许添加附件。
 * 独立函数便于单测，也避免 AppView 主函数继续增加分支。
 */
export function canAttachMaterial(
  hasActiveSession: boolean,
  sessionWorkspace: string | undefined,
  materialWorkspace: string | undefined,
): boolean {
  if (!hasActiveSession) return false;
  if (!sessionWorkspace) return true;
  return sessionWorkspace === materialWorkspace;
}
