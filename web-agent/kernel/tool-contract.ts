import type { ToolDef, ToolSideEffect } from './types';

/** 只读白名单：子代理/只读角色只能侦查世界，不能改变世界；不含委派工具以防递归。 */
export const READ_ONLY_TOOL_NAMES: ReadonlySet<string> = new Set([
  'list_dir',
  'read_file',
  'glob',
  'grep',
  'web_search',
  'web_fetch',
  'web_crawl',
  'list_skills',
  'get_skill',
  'get_skill_file',
  'recall_facts',
  'list_memory_blocks',
  'plugin_status',
  'mcp_status',
  'todo_list',
]);

/** 委派类工具永远不交给子代理/只读角色，避免 tools:"all" 打开递归委派的成本放大器。 */
export const DELEGATION_TOOL_NAMES: ReadonlySet<string> = new Set(['run_subagent', 'run_parallel', 'run_review', 'handoff_to']);

/** 角色工具范围：all 保持全量；readonly 只保留无副作用侦查工具。 */
export function toolsForRoleScope<T extends Pick<ToolDef, 'name'>>(tools: readonly T[], scope?: 'all' | 'readonly'): T[] {
  return scope === 'readonly' ? tools.filter((tool) => READ_ONLY_TOOL_NAMES.has(tool.name)) : [...tools];
}

/** Resolve the call-specific side effect; classifier failures stay on the conservative static contract. */
export function effectiveToolSideEffect(tool: Pick<ToolDef, 'sideEffect' | 'classifySideEffect'>, args?: unknown): ToolSideEffect {
  if (!tool.classifySideEffect) return tool.sideEffect ?? 'external';
  try {
    return tool.classifySideEffect(args) ?? tool.sideEffect ?? 'external';
  } catch {
    return tool.sideEffect ?? 'external';
  }
}

/** 只读/无副作用工具不进入恢复账本：恢复时应重新观察，不能复用旧文件/网页结果。 */
export function shouldJournalToolEffect(tool: Pick<ToolDef, 'sideEffect' | 'classifySideEffect'>, args?: unknown): boolean {
  const sideEffect = effectiveToolSideEffect(tool, args);
  return sideEffect !== 'none' && sideEffect !== 'read';
}

/** 给 LLM 与审计面展示的副作用标签；未声明按 external 处理，保持恢复账本保守行为。 */
export function toolSideEffectLabel(tool: Pick<ToolDef, 'sideEffect' | 'classifySideEffect'>, args?: unknown): ToolSideEffect {
  return effectiveToolSideEffect(tool, args);
}
