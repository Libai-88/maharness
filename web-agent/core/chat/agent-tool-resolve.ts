/**
 * agent-tool-resolve.ts —— 工具调用解析与权限判定（从 agent-tool-preflight.ts 拆出）。
 * manage_tools({action:'call'}) 在此解包为目标工具 + 目标参数。
 */
import { randomUUID } from 'node:crypto';
import { CATALOG_MANAGER_TOOLS, catalogToolEnabled } from './agent-runtime';
import { isToolDisabled } from './tool-governance';
import type { ToolCall, ToolDef, ToolSideEffect } from '../../kernel/plugin-api';

export interface ResolvedToolCall {
  tool?: ToolDef;
  args: unknown;
  argsError: string | null;
  resultId: string;
  /** 事件/账本/历史展示用名称：解包后为目标工具名。 */
  displayName?: string;
  viaManageTools?: boolean;
  error?: { code: string; message: string };
}

export interface ResolveToolInput {
  opts: { runId?: string; principalRole?: string; resolveTools?: () => ToolDef[] };
  tc: Pick<ToolCall, 'id'> & { function: { name: string; arguments?: string } };
  issuedTools: ToolDef[];
  issuedAuthorizedTools: ToolDef[];
  toolDefs: ToolDef[];
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function notEnabled(
  tool: ToolDef,
  args: unknown,
  argsError: string | null,
  resultId: string,
  displayName: string,
  viaManageTools?: boolean,
): ResolvedToolCall {
  return {
    tool,
    args,
    argsError,
    resultId,
    displayName,
    ...(viaManageTools ? { viaManageTools: true } : {}),
    error: {
      code: 'TOOL_NOT_ENABLED',
      message: `工具「${displayName}」未启用或已释放：请先 manage_tools({action:"enable",names:["${displayName}"]}) 再调用`,
    },
  };
}

/** 网关调用：校验目标授权与启用状态，返回解包后的工具与参数。 */
function resolveGatewayCall(input: ResolveToolInput, direct: ToolDef, args: Record<string, unknown>, resultId: string): ResolvedToolCall {
  const targetName = typeof args.name === 'string' ? args.name.trim() : '';
  const gatewayArgs = args.arguments;
  if (!targetName || !isPlainObject(gatewayArgs)) {
    return { tool: direct, args, argsError: 'manage_tools call 需要非空 name 与对象 arguments', resultId };
  }
  const target = input.issuedAuthorizedTools.find((t) => t.name === targetName);
  if (!target) {
    return {
      args: gatewayArgs,
      argsError: null,
      resultId,
      displayName: targetName,
      viaManageTools: true,
      error: { code: 'TOOL_NOT_AUTHORIZED', message: `工具「${targetName}」不存在或未授权，无法调用` },
    };
  }
  if (!catalogToolEnabled(input.toolDefs, targetName)) {
    return notEnabled(target, gatewayArgs, null, resultId, targetName, true);
  }
  return { tool: target, args: gatewayArgs, argsError: null, resultId, displayName: targetName, viaManageTools: true };
}

function missingTool(
  input: ResolveToolInput,
  callName: string,
  args: unknown,
  argsError: string | null,
  resultId: string,
): ResolvedToolCall {
  const authorized = input.issuedAuthorizedTools.find((t) => t.name === callName);
  const hint = authorized
    ? catalogToolEnabled(input.toolDefs, authorized.name)
      ? `；该工具已启用但不在工具面，请用 manage_tools({action:"call",name:"${authorized.name}",arguments:{...}}) 调用`
      : `；该工具已授权但尚未启用，请先 manage_tools({action:"enable",names:["${authorized.name}"]}) 再用 call 调用`
    : '';
  return {
    args,
    argsError,
    resultId,
    displayName: callName,
    error: { code: 'TOOL_NOT_FOUND', message: `工具不存在: ${callName}${hint}` },
  };
}

/** 解析工具调用；manage_tools({action:'call'}) 在此解包为目标工具 + 目标参数。 */
export function resolveTool(input: ResolveToolInput): ResolvedToolCall {
  let args: unknown = {};
  let argsError: string | null = null;
  try {
    args = JSON.parse(input.tc.function.arguments || '{}');
  } catch {
    args = { _raw: input.tc.function.arguments };
    argsError = '工具参数不是合法 JSON';
  }
  const resultId = input.opts.runId ? randomUUID() : input.tc.id;
  const callName = input.tc.function.name;
  if (isToolDisabled(callName))
    return { args, argsError, resultId, displayName: callName, error: { code: 'TOOL_DISABLED', message: `工具 ${callName} 已被全局禁用` } };
  const direct = input.issuedTools.find((t) => t.name === callName);
  if (direct?.name === 'manage_tools' && !argsError && isPlainObject(args) && args.action === 'call') {
    const via = resolveGatewayCall(input, direct, args, resultId);
    const targetName = via.displayName ?? via.tool?.name ?? '';
    if (isToolDisabled(targetName)) return { ...via, error: { code: 'TOOL_DISABLED', message: `工具 ${targetName} 已被全局禁用` } };
    return via;
  }
  if (!direct) return missingTool(input, callName, args, argsError, resultId);
  if (!catalogToolEnabled(input.toolDefs, direct.name)) {
    return notEnabled(direct, args, argsError, resultId, direct.name);
  }
  return { tool: direct, args, argsError, resultId };
}

export function permissionDenied(input: ResolveToolInput, tool: ToolDef, effect: ToolSideEffect, viaManageTools = false): boolean {
  const current = input.opts.resolveTools?.();
  const catalogExempt =
    CATALOG_MANAGER_TOOLS.has(tool.name) || ['recall_tool_result', 'read_history', 'search_history'].includes(tool.name);
  // 解包调用：目标通常不在 payload，跳过"当前活跃名单包含"检查，改为校验授权表 + catalog enabled。
  const notListed = viaManageTools
    ? !input.issuedAuthorizedTools.some((item) => item.name === tool.name) || !catalogToolEnabled(input.toolDefs, tool.name)
    : current !== undefined && !catalogExempt && !current.some((item) => item.name === tool.name);
  return (
    notListed ||
    (input.opts.principalRole === 'readonly' && !tool.delegates && effect !== 'none' && effect !== 'read') ||
    (tool.permissions?.includes('admin') && input.opts.principalRole !== undefined && input.opts.principalRole !== 'admin')
  );
}
