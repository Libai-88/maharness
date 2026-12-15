/**
 * Agent 模式策略：用户只选 minimal / standard / full，运行时只读展开后的快照。
 *
 * 关键约束：
 * - full 只关闭 harness 层边界，不关闭 OS/租户/远端鉴权；
 * - full 必须显式确认，旧 harnessProfile 不能隐式映射到 full；
 * - 快照一经写入 RunRecord 就不再重新解释，避免运行中提权。
 */
import type { ToolDef } from '../../kernel/plugin-api';

export interface ResolvedAgentMode {
  id: 'minimal' | 'standard' | 'full';
  version: 1;
  surface: {
    profile: 'minimal' | 'standard';
    prompt: 'minimal' | 'standard';
    toolCatalog: 'none' | 'auto';
    toolScope: 'shell' | 'authorized';
    personas: boolean;
    rules: boolean;
    taskPlugins: boolean;
    historyArchive: boolean;
    resultTool: 'always' | 'lazy';
    historyEdit: 'off' | 'on' | 'lazy';
    contextPolicy: 'threshold' | 'model';
    meter: boolean;
  };
  access: {
    approval: 'guarded' | 'unrestricted';
    permissionProfile: 'standard' | 'developer';
    network: boolean;
    process: boolean;
  };
  budget: { maxTurns: number };
}

export type AgentMode = ResolvedAgentMode['id'];
type ToolGroup = 'read' | 'write' | 'shell' | 'network' | 'delegate' | 'admin';

export const AGENT_MODE_VERSION = 1;

/** 风险确认文案版本；文案变化后旧确认不能复用。 */
export const FULL_ACCESS_NOTICE_VERSION = 'full-access-2026-12-15';

const PRESETS: Record<AgentMode, ResolvedAgentMode> = {
  minimal: {
    id: 'minimal',
    version: AGENT_MODE_VERSION,
    surface: {
      profile: 'minimal',
      prompt: 'minimal',
      toolCatalog: 'none',
      toolScope: 'shell',
      personas: false,
      rules: false,
      taskPlugins: false,
      historyArchive: false,
      resultTool: 'lazy',
      historyEdit: 'lazy',
      contextPolicy: 'model',
      meter: true,
    },
    access: { approval: 'guarded', permissionProfile: 'standard', network: true, process: true },
    budget: { maxTurns: 200 },
  },
  standard: {
    id: 'standard',
    version: AGENT_MODE_VERSION,
    surface: {
      profile: 'standard',
      prompt: 'standard',
      toolCatalog: 'auto',
      toolScope: 'authorized',
      personas: true,
      rules: true,
      taskPlugins: true,
      historyArchive: true,
      resultTool: 'always',
      historyEdit: 'off',
      contextPolicy: 'threshold',
      meter: false,
    },
    access: { approval: 'guarded', permissionProfile: 'standard', network: true, process: true },
    budget: { maxTurns: 30 },
  },
  full: {
    id: 'full',
    version: AGENT_MODE_VERSION,
    surface: {
      profile: 'standard',
      prompt: 'standard',
      toolCatalog: 'auto',
      toolScope: 'authorized',
      personas: true,
      rules: true,
      taskPlugins: true,
      historyArchive: true,
      resultTool: 'always',
      historyEdit: 'lazy',
      contextPolicy: 'threshold',
      meter: true,
    },
    access: { approval: 'unrestricted', permissionProfile: 'developer', network: true, process: true },
    budget: { maxTurns: 200 },
  },
};

/** 旧档位只映射到最小/标准；未知值回落 standard，绝不回落 full。 */
export function modeFromLegacy(profile?: string | null): AgentMode {
  return profile === 'freehand' ? 'minimal' : 'standard';
}

export function isAgentMode(value: unknown): value is AgentMode {
  return value === 'minimal' || value === 'standard' || value === 'full';
}

/** 未知/缺失一律 standard（fail-closed）。 */
export function resolveAgentMode(mode?: string | null, legacyProfile?: string | null): ResolvedAgentMode {
  if (isAgentMode(mode)) return clone(PRESETS[mode]);
  return clone(PRESETS[modeFromLegacy(legacyProfile)]);
}

/** 运行期读取快照；旧 run 没快照时按 agentMode/harnessProfile 派生，不写库。 */
export function modeOfRecord(record: {
  agentMode?: AgentMode;
  modeSnapshot?: unknown;
  harnessProfile?: 'guided' | 'freehand';
}): ResolvedAgentMode {
  const snapshot = record.modeSnapshot as ResolvedAgentMode | undefined;
  if (snapshot?.version === AGENT_MODE_VERSION && isAgentMode(snapshot.id)) return snapshot;
  return resolveAgentMode(record.agentMode, record.harnessProfile);
}

/** full 是唯一 unrestricted 预设；其它模式即使误传快照也不能提权。 */
export function effectiveApproval(record: { agentMode?: AgentMode; modeSnapshot?: unknown; harnessProfile?: 'guided' | 'freehand' }) {
  const mode = modeOfRecord(record);
  return mode.id === 'full' && mode.access.approval === 'unrestricted' ? 'unrestricted' : 'guarded';
}

export function maxTurnsOf(record: {
  agentMode?: AgentMode;
  modeSnapshot?: unknown;
  harnessProfile?: 'guided' | 'freehand';
  maxTurns?: number;
}): number {
  return record.maxTurns ?? modeOfRecord(record).budget.maxTurns;
}

/** 工具分组：显式 group 优先；否则按 permissions/sideEffect 推导，第三方工具也能收敛。 */
export function toolGroup(tool: Pick<ToolDef, 'group' | 'permissions' | 'sideEffect' | 'delegates'>): ToolGroup {
  if (tool.group) return tool.group;
  if (tool.delegates) return 'delegate';
  if (tool.permissions.includes('admin')) return 'admin';
  if (tool.permissions.includes('network')) return 'network';
  if (tool.permissions.includes('process')) return 'shell';
  if (tool.permissions.includes('workspace.write')) return 'write';
  return 'read';
}

/** 模式允许的工具名；authorized 交给 run 的 toolNames/授权集过滤。 */
export function toolAllowedByMode(
  mode: ResolvedAgentMode,
  tool: Pick<ToolDef, 'name' | 'group' | 'permissions' | 'sideEffect' | 'delegates'>,
): boolean {
  if (mode.surface.toolScope !== 'shell') return true;
  // 历史内置 shell 的名字优先，避免第三方/测试桩没有 process 权限时被误判。
  if (tool.name === 'powershell_execute') return true;
  return toolGroup(tool) === 'shell';
}

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}
