import type { McpToolSchema } from '../../core/mcp/server';
import type { ToolResult } from '../../kernel/plugin-api';
import { LOOPBACK_MAX_DEPTH, type LoopbackToolDeps, type LoopbackTurnCall } from './types';

/** 写工具永不进入白名单；即使未来登记，也必须在调用时逐项审批，不能仅凭 turn 凭据放行。 */
const WRITE_TOOLS = new Set(['apply_external_changes', 'write_file', 'edit_file', 'delete_file', 'run_shell', 'powershell_execute']);

const SEARCH_SCHEMA: McpToolSchema = {
  name: 'search_materials',
  description: '在当前绑定工作区内只读搜索文本资料（受数量与大小上限约束）',
  parameters: {
    type: 'object',
    properties: {
      query: { type: 'string', description: '搜索关键词' },
      limit: { type: 'number', description: '最多返回条数，默认 10，上限 50' },
    },
    required: ['query'],
  },
};

const SKILL_SCHEMA: McpToolSchema = {
  name: 'get_skill',
  description: '只读取已安装技能说明（按名称）',
  parameters: {
    type: 'object',
    properties: { name: { type: 'string', description: '技能名称' } },
    required: ['name'],
  },
};

const SUBAGENT_SCHEMA: McpToolSchema = {
  name: 'run_internal_subagent',
  description: '在当前父轮次下派生只读内部子任务（spawn），或等待/取消本 turn 派生的子任务（wait/cancel）',
  parameters: {
    type: 'object',
    properties: {
      action: { type: 'string', enum: ['spawn', 'wait', 'cancel'] },
      objective: { type: 'string', description: 'spawn 必填：子任务目标' },
      instructions: { type: 'string', description: 'spawn 可选：补充指令' },
      childRunId: { type: 'string', description: 'wait/cancel 必填：本 turn 派生的子任务 id' },
      timeoutMs: { type: 'number', description: 'wait 可选：等待上限（1-60000ms）' },
    },
    required: ['action'],
  },
};

export function exposedToolSchemas(readOnly: boolean): McpToolSchema[] {
  return readOnly ? [SEARCH_SCHEMA, SKILL_SCHEMA] : [SEARCH_SCHEMA, SKILL_SCHEMA, SUBAGENT_SCHEMA];
}

function plainArgs(raw: unknown): Record<string, unknown> {
  return raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
}

function textOf(args: Record<string, unknown>, key: string, max: number): string | undefined {
  const value = args[key];
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 && trimmed.length <= max ? trimmed : undefined;
}

function clampNumber(value: unknown, fallback: number, min: number, max: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
  return Math.min(max, Math.max(min, Math.trunc(value)));
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

async function approvedWriteTool(
  name: string,
  args: Record<string, unknown>,
  call: LoopbackTurnCall,
  deps: LoopbackToolDeps,
): Promise<ToolResult> {
  if (call.readOnly || !deps.approveWriteTool) {
    return { ok: false, error: 'APPROVAL_REQUIRED: 写工具必须逐项审批，不能仅凭 turn 凭据放行' };
  }
  let approved = false;
  try {
    approved = await deps.approveWriteTool({ name, args, turn: call.binding });
  } catch {
    approved = false;
  }
  if (!approved) return { ok: false, error: 'APPROVAL_REQUIRED: 写工具逐项审批未通过' };
  return { ok: false, error: `TOOL_NOT_EXPOSED: 写工具尚未开放（${name}）` };
}

async function searchMaterialsTool(args: Record<string, unknown>, call: LoopbackTurnCall, deps: LoopbackToolDeps): Promise<ToolResult> {
  const query = textOf(args, 'query', 500);
  if (!query) return { ok: false, error: 'INVALID_ARGUMENT: query 必须是 1-500 字字符串' };
  const limit = clampNumber(args.limit, 10, 1, 50);
  try {
    return await deps.searchMaterials({ query, limit }, call);
  } catch (error) {
    return { ok: false, error: `SEARCH_FAILED: ${errorText(error)}` };
  }
}

async function getSkillTool(args: Record<string, unknown>, call: LoopbackTurnCall, deps: LoopbackToolDeps): Promise<ToolResult> {
  const name = textOf(args, 'name', 200);
  if (!name) return { ok: false, error: 'INVALID_ARGUMENT: name 必须是 1-200 字字符串' };
  try {
    return await deps.getSkill({ name }, call);
  } catch (error) {
    return { ok: false, error: `SKILL_FAILED: ${errorText(error)}` };
  }
}

async function spawnSubagentAction(args: Record<string, unknown>, call: LoopbackTurnCall, deps: LoopbackToolDeps): Promise<ToolResult> {
  if (call.binding.depth >= LOOPBACK_MAX_DEPTH) {
    return { ok: false, error: `DEPTH_LIMIT: 外部链最大嵌套 ${LOOPBACK_MAX_DEPTH} 层，当前层拒绝继续派发` };
  }
  if (call.binding.ancestors.includes(call.binding.runId) || call.binding.ancestors.includes(call.binding.sessionId)) {
    return { ok: false, error: 'ANCESTRY_REJECTED: 祖先链已包含当前节点，拒绝回派' };
  }
  const objective = textOf(args, 'objective', 2000);
  if (!objective) return { ok: false, error: 'INVALID_ARGUMENT: objective 必须是 1-2000 字字符串' };
  const instructions = textOf(args, 'instructions', 4000);
  const spawned = await deps.spawnSubagent({ objective, ...(instructions ? { instructions } : {}) }, call);
  if (!spawned.ok) return { ok: false, error: spawned.error };
  call.trackChild(spawned.childRunId);
  return { ok: true, data: { action: 'spawn', childRunId: spawned.childRunId, status: 'spawned' } };
}

function ownedChild(args: Record<string, unknown>, call: LoopbackTurnCall): string | undefined {
  const childRunId = textOf(args, 'childRunId', 200);
  if (!childRunId || !call.children().includes(childRunId)) return undefined;
  return childRunId;
}

async function waitSubagentAction(args: Record<string, unknown>, call: LoopbackTurnCall, deps: LoopbackToolDeps): Promise<ToolResult> {
  const childRunId = ownedChild(args, call);
  if (!childRunId) return { ok: false, error: 'CHILD_NOT_OWNED: 只能等待/取消本 turn 直接派生的子任务' };
  const timeoutMs = clampNumber(args.timeoutMs, 30_000, 1, 60_000);
  try {
    const outcome = await deps.waitSubagent({ childRunId, timeoutMs }, call);
    return { ok: true, data: { action: 'wait', childRunId, ...outcome } };
  } catch (error) {
    return { ok: false, error: `WAIT_FAILED: ${errorText(error)}` };
  }
}

async function cancelSubagentAction(args: Record<string, unknown>, call: LoopbackTurnCall, deps: LoopbackToolDeps): Promise<ToolResult> {
  const childRunId = ownedChild(args, call);
  if (!childRunId) return { ok: false, error: 'CHILD_NOT_OWNED: 只能等待/取消本 turn 直接派生的子任务' };
  try {
    await deps.cancelSubagent(childRunId, call);
    return { ok: true, data: { action: 'cancel', childRunId, status: 'cancelled' } };
  } catch (error) {
    return { ok: false, error: `CANCEL_FAILED: ${errorText(error)}` };
  }
}

async function subagentTool(args: Record<string, unknown>, call: LoopbackTurnCall, deps: LoopbackToolDeps): Promise<ToolResult> {
  if (call.readOnly) return { ok: false, error: 'FORBIDDEN_READONLY: 只读凭据不能派发子任务' };
  switch (args.action) {
    case 'spawn':
      return spawnSubagentAction(args, call, deps);
    case 'wait':
      return waitSubagentAction(args, call, deps);
    case 'cancel':
      return cancelSubagentAction(args, call, deps);
    default:
      return { ok: false, error: 'INVALID_ARGUMENT: action 仅支持 spawn/wait/cancel' };
  }
}

/** loopback MCP 工具总入口：写工具需逐项审批，其余仅白名单内的只读/低副作用能力。 */
export async function invokeLoopbackTool(
  name: string,
  rawArgs: unknown,
  call: LoopbackTurnCall,
  deps: LoopbackToolDeps,
): Promise<ToolResult> {
  const args = plainArgs(rawArgs);
  if (WRITE_TOOLS.has(name)) return approvedWriteTool(name, args, call, deps);
  if (name === 'search_materials') return searchMaterialsTool(args, call, deps);
  if (name === 'get_skill') return getSkillTool(args, call, deps);
  if (name === 'run_internal_subagent') return subagentTool(args, call, deps);
  return { ok: false, error: `TOOL_NOT_EXPOSED: ${name}` };
}
