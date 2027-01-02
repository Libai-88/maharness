/**
 * agent-tool-resolve.ts —— 工具调用解析与权限判定（从 agent-tool-preflight.ts 拆出）。
 * manage_tools({action:'call'}) 在此解包为目标工具 + 目标参数。
 */
import { randomUUID } from 'node:crypto';
import { CATALOG_MANAGER_TOOLS, catalogToolEnabled } from './agent-runtime';
import { repairToolArgs, unwrapToolArgsBySchema } from './tool-args-normalize';
import { isToolDisabled } from './tool-governance';
import type { ToolCall, ToolDef, ToolSideEffect } from '../../kernel/plugin-api';

export interface ResolvedToolCall {
  tool?: ToolDef;
  args: unknown;
  argsError: string | null;
  argsErrorCode?: string;
  argsRepaired?: string[];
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

function looseName(name: string): string {
  return name.toLowerCase().replace(/[^a-z0-9\u4e00-\u9fa5]/g, '');
}

/** 精确名优先；找不到时按大小写/分隔符归一化做唯一匹配（避免非原生模型把 mcp_x 写成 MCP-X）。 */
export function resolveToolByName<T extends { name: string }>(list: T[], rawName: string): T | undefined {
  const direct = list.find((item) => item.name === rawName);
  if (direct) return direct;
  const target = looseName(rawName);
  if (!target) return undefined;
  const matches = list.filter((item) => looseName(item.name) === target);
  return matches.length === 1 ? matches[0] : undefined;
}

function disabledNames(...names: string[]): boolean {
  return names.some(isToolDisabled);
}

function closestToolNames(list: { name: string }[], rawName: string): string[] {
  const target = looseName(rawName);
  if (!target) return [];
  return list
    .map((item) => {
      const candidate = looseName(item.name);
      const hit = candidate.includes(target) || target.includes(candidate) ? 2 : sharedBigrams(candidate, target);
      return { name: item.name, hit };
    })
    .filter((item) => item.hit > 0)
    .sort((a, b) => b.hit - a.hit || a.name.localeCompare(b.name))
    .slice(0, 4)
    .map((item) => item.name);
}

function sharedBigrams(a: string, b: string): number {
  let hits = 0;
  for (let i = 0; i < a.length - 1; i++) if (b.includes(a.slice(i, i + 2))) hits++;
  return hits >= 2 ? 1 : 0;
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
    ...(argsError && argsError.includes('TOOL_ARGS_INVALID_JSON') ? { argsErrorCode: 'TOOL_ARGS_INVALID_JSON' } : {}),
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
function resolveGatewayCall(
  input: ResolveToolInput,
  direct: ToolDef,
  args: Record<string, unknown>,
  resultId: string,
  outerRepaired: string[] = [],
): ResolvedToolCall {
  const targetName = typeof args.name === 'string' ? args.name.trim() : '';
  const rawGatewayArgs = args.arguments;
  const argStr = typeof rawGatewayArgs === 'string' ? rawGatewayArgs : null;
  const parsedGateway = argStr !== null ? repairToolArgs(argStr) : null;
  const gatewayArgs = parsedGateway?.ok ? parsedGateway.args : rawGatewayArgs;
  if (!targetName || !isPlainObject(gatewayArgs)) {
    return { tool: direct, args, argsError: 'manage_tools call 需要非空 name 与对象 arguments', resultId };
  }
  const target = resolveToolByName(input.issuedAuthorizedTools, targetName);
  if (!target) {
    const suggestions = closestToolNames(input.issuedAuthorizedTools, targetName);
    return {
      args: gatewayArgs,
      argsError: null,
      resultId,
      displayName: targetName,
      viaManageTools: true,
      error: {
        code: 'TOOL_NOT_AUTHORIZED',
        message: `工具「${targetName}」不存在或未授权，无法调用${suggestions.length ? `；可用工具: ${suggestions.join('、')}` : ''}`,
      },
    };
  }
  const unwrapped = unwrapToolArgsBySchema(target.parameters as Record<string, unknown> | undefined, gatewayArgs);
  const repaired = [...outerRepaired, ...(parsedGateway?.repaired ?? []).map((l) => `arguments:${l}`), ...unwrapped.repaired];
  const withRepair = repaired.length ? { argsRepaired: repaired } : {};
  if (!catalogToolEnabled(input.toolDefs, target.name)) {
    return { ...notEnabled(target, unwrapped.value, null, resultId, target.name, true), ...withRepair };
  }
  return { tool: target, args: unwrapped.value, argsError: null, resultId, displayName: target.name, viaManageTools: true, ...withRepair };
}

function missingTool(
  input: ResolveToolInput,
  callName: string,
  args: unknown,
  argsError: string | null,
  resultId: string,
): ResolvedToolCall {
  const authorized = resolveToolByName(input.issuedAuthorizedTools, callName);
  const suggestions = closestToolNames(input.issuedAuthorizedTools, callName);
  const hint = authorized
    ? catalogToolEnabled(input.toolDefs, authorized.name)
      ? `；该工具已启用但不在工具面，请用 manage_tools({action:"call",name:"${authorized.name}",arguments:{...}}) 调用`
      : `；该工具已授权但尚未启用，请先 manage_tools({action:"enable",names:["${authorized.name}"]}) 再用 call 调用`
    : suggestions.length
      ? `；你是不是想用: ${suggestions.join('、')}`
      : '';
  return {
    args,
    argsError,
    resultId,
    displayName: authorized?.name ?? callName,
    error: { code: 'TOOL_NOT_FOUND', message: `工具不存在: ${callName}${hint}` },
  };
}

/** 解析工具调用；manage_tools({action:'call'}) 在此解包为目标工具 + 目标参数。 */
export function resolveTool(input: ResolveToolInput): ResolvedToolCall {
  const callName = input.tc.function.name;
  const direct = resolveToolByName(input.issuedTools, callName);
  const canonicalName = direct?.name ?? callName;
  const parsed = repairToolArgs(input.tc.function.arguments, direct?.parameters as Record<string, unknown> | undefined);
  const args = parsed.args;
  const argsError = parsed.argsError;
  const argsErrorCode = parsed.errorCode;
  const resultId = input.opts.runId ? randomUUID() : input.tc.id;
  const meta = {
    ...(argsErrorCode ? { argsErrorCode } : {}),
    ...(parsed.repaired.length ? { argsRepaired: parsed.repaired } : {}),
  };
  if (disabledNames(callName, canonicalName))
    return {
      args,
      argsError,
      ...meta,
      resultId,
      displayName: canonicalName,
      error: { code: 'TOOL_DISABLED', message: `工具 ${canonicalName} 已被全局禁用` },
    };
  if (direct?.name === 'manage_tools' && !argsError && isPlainObject(args) && args.action === 'call') {
    const via = resolveGatewayCall(input, direct, args, resultId, parsed.repaired);
    const targetName = via.displayName ?? via.tool?.name ?? '';
    if (isToolDisabled(targetName)) return { ...via, error: { code: 'TOOL_DISABLED', message: `工具 ${targetName} 已被全局禁用` } };
    return via;
  }
  if (!direct) return { ...missingTool(input, callName, args, argsError, resultId), ...meta };
  if (!catalogToolEnabled(input.toolDefs, direct.name)) {
    return { ...notEnabled(direct, args, argsError, resultId, direct.name), ...meta };
  }
  return { tool: direct, args, argsError, resultId, ...meta };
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
