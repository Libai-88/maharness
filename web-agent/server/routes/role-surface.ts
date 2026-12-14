import type { Kernel } from '../../kernel';
import { toolsForRoleScope } from '../../kernel/core-sdk/tools';
import type { RunRecord } from '../../kernel/run';
import type { ToolDef } from '../../kernel/types';
import type { Store } from '../db';

type PromptSource = { getPrompt: () => string };

/** 首轮工具面与角色实际工具面的交集：persona 不能按已被角色过滤掉的工具激活。 */
export function activationTools(initialTools: readonly string[], effectiveTools: readonly Pick<ToolDef, 'name'>[]): string[] {
  const allowed = new Set(effectiveTools.map((tool) => tool.name));
  return initialTools.filter((name) => allowed.has(name));
}

/** handoff 角色接管：会话持久化的 role 决定本轮提示词与工具范围；freehand 保持固定提示词。 */
export function resolveRoleSurface(
  kernel: Kernel,
  chat: PromptSource,
  store: Store,
  record: RunRecord,
  availableTools: ToolDef[],
  freehand: boolean,
): { systemPrompt: string; tools: ToolDef[] } {
  const sessionRole = freehand ? '' : (store.getSession(record.sessionId)?.role ?? '');
  const role = sessionRole
    ? kernel.plugins
        .capabilities('role')
        .map((capability) => capability.role)
        .find((candidate) => candidate.id === sessionRole)
    : undefined;
  return {
    systemPrompt: role ? `${role.systemPrompt}\n\n${chat.getPrompt()}` : chat.getPrompt(),
    tools: toolsForRoleScope(availableTools, role?.tools),
  };
}
