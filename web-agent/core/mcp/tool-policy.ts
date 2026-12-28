/** MCP 工具级策略类型与解析：精确工具名 > 通配 * > server 级默认。 */
import type { ServerCfg } from './protocol';

export interface McpToolPolicy {
  enabled?: boolean;
  approval?: boolean;
  /** 是否允许参与只读并行批次：false 强制退回串行；true 仅在只读、非破坏且免审批时生效 */
  parallel?: boolean;
  reason?: string;
}

export interface McpToolState {
  name: string;
  exposedName: string;
  enabled: boolean;
  approval: boolean;
  readOnly?: boolean;
  parallelSafe?: boolean;
  policySource: 'tool' | 'wildcard' | 'server';
  reason?: string;
}

/** 解析只读并行策略开关（不改动 resolveMcpToolPolicy 返回 shape，兼容既有 deepEqual 契约） */
export function resolveMcpParallelPolicy(cfg: Pick<ServerCfg, 'parallelReadOnly' | 'toolPolicies'>, toolName: string): boolean {
  const policies = cfg.toolPolicies ?? {};
  const exact = Object.hasOwn(policies, toolName) ? policies[toolName] : undefined;
  const wildcard = Object.hasOwn(policies, '*') ? policies['*'] : undefined;
  const override = exact?.parallel ?? wildcard?.parallel;
  if (override === false) return false;
  return cfg.parallelReadOnly !== false;
}

export interface ResolvedMcpToolPolicy {
  enabled: boolean;
  approval: boolean;
  policySource: 'tool' | 'wildcard' | 'server';
  reason?: string;
}

function policyReason(
  policySource: ResolvedMcpToolPolicy['policySource'],
  toolName: string,
  enabled: boolean,
  approval: boolean,
  serverApproval: boolean,
): string | undefined {
  if (policySource === 'server') return undefined;
  const target = policySource === 'tool' ? toolName : '*';
  const enabledNote = enabled ? '' : '禁用';
  const approvalNote = approval === serverApproval ? '' : approval ? '，需要审批' : '，免审批';
  return `按工具策略（${target}）${enabledNote}${approvalNote}`;
}

export function resolveMcpToolPolicy(cfg: Pick<ServerCfg, 'approval' | 'toolPolicies'>, toolName: string): ResolvedMcpToolPolicy {
  const policies = cfg.toolPolicies ?? {};
  const has = (key: string) => Object.hasOwn(policies, key);
  const exact = has(toolName) ? policies[toolName] : undefined;
  const wildcard = has('*') ? policies['*'] : undefined;
  const policySource: ResolvedMcpToolPolicy['policySource'] = exact !== undefined ? 'tool' : wildcard !== undefined ? 'wildcard' : 'server';
  const enabled = exact?.enabled ?? wildcard?.enabled ?? true;
  const approval = exact?.approval ?? wildcard?.approval ?? cfg.approval !== false;
  const reason = exact?.reason ?? wildcard?.reason ?? policyReason(policySource, toolName, enabled, approval, cfg.approval !== false);
  return { enabled, approval, policySource, ...(reason ? { reason } : {}) };
}

export function approvalGateReason(approval: boolean, customReason: string | undefined, toolName: string): string {
  const label = toolName ? `「${toolName}」` : '';
  if (!approval) return customReason ? `${customReason}（已显式免审批）` : '';
  if (customReason) return `${customReason}。MCP 外部工具${label}需要用户审批`;
  return `MCP 外部工具${label}默认需用户审批（外部 server 的代码/数据不受本内核约束）`;
}
