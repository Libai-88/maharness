/**
 * core/chat/agent-tool-args.ts —— 工具参数校验与别名归一化。
 *
 * 从 preflight 拆出：让参数校验错误可操作（最小调用示例），同时把常见参数别名归一化。
 */
import type { ToolDef } from '../../kernel/plugin-api';
import { usageOf, validateToolArguments } from './agent-runtime';

/** 去掉不可 structuredClone 的运行时函数/调度字段，只保留 schema 与元数据供钩子快照使用。 */
export function stripToolRuntime(
  tool: ToolDef,
): Omit<ToolDef, 'handler' | 'assessApproval' | 'executionTimeoutMs' | 'classifySideEffect' | 'normalizeArgs'> {
  const {
    handler: _handler,
    assessApproval: _assess,
    executionTimeoutMs: _timeout,
    classifySideEffect: _classify,
    normalizeArgs: _normalize,
    ...rest
  } = tool;
  return rest;
}

export function invalidArgumentMessage(tool: ToolDef, toolArgs: unknown, argsError: string | null): string | null {
  if (argsError) return argsError;
  const issues = validateToolArguments(tool, toolArgs);
  const more = issues.length > 8 ? `；另有 ${issues.length - 8} 项` : '';
  return issues.length ? `工具参数不符合 schema：${issues.slice(0, 8).join('；')}${more}。最小调用：${usageOf(tool)}` : null;
}

/** 归一化模型常见的参数别名（如 target_file→path）；失败时保留原参数交给 schema 校验。 */
export function normalizeToolArgs(tool: ToolDef | undefined, args: unknown): unknown {
  if (!tool?.normalizeArgs || typeof args !== 'object' || args === null || Array.isArray(args)) return args;
  try {
    return tool.normalizeArgs(args as Record<string, unknown>);
  } catch {
    return args;
  }
}
