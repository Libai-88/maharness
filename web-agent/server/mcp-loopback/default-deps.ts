import type { Kernel } from '../../kernel';
import type { Store } from '../db';
import type { RunService } from '../run-service';
import { LoopbackSubagentHub } from './subagent-hub';
import type { LoopbackToolDeps } from './types';
import { searchWorkspaceFiles } from './workspace-search';

interface SkillsServiceShape {
  get?: (name: string) => { ok: boolean; content?: string; error?: string };
}

function workspaceRoot(store: Store, workspaceId: string): string | undefined {
  return store.listWorkspaces().find((workspace) => workspace.id === workspaceId)?.path;
}

/** 宿主默认工具实现：工作区只读搜索、已安装技能读取、内部只读子任务 Spawn/Wait。 */
export function createHostLoopbackDeps(kernel: Kernel, store: Store, runs: RunService): LoopbackToolDeps {
  const hub = new LoopbackSubagentHub(runs);
  return {
    async searchMaterials({ query, limit }, turn) {
      const root = workspaceRoot(store, turn.binding.workspaceId);
      if (!root) return { ok: false, error: 'WORKSPACE_NOT_FOUND: 绑定工作区不存在' };
      return { ok: true, data: { query, matches: searchWorkspaceFiles(root, query, limit ?? 10) } };
    },
    async getSkill({ name }, turn) {
      const service = kernel.plugins?.resolveService('service:skills') as SkillsServiceShape | undefined;
      if (!service?.get) return { ok: false, error: 'SKILL_SERVICE_UNAVAILABLE' };
      const result = service.get(name);
      if (!result?.ok) return { ok: false, error: result?.error ?? 'SKILL_NOT_FOUND' };
      const root = workspaceRoot(store, turn.binding.workspaceId);
      return { ok: true, data: { name, ...(root ? { workspace: turn.binding.workspaceId } : {}), content: result.content ?? '' } };
    },
    spawnSubagent: (input, turn) => hub.spawn(input, turn),
    waitSubagent: ({ childRunId, timeoutMs }) => hub.wait(childRunId, timeoutMs ?? 30_000),
    cancelSubagent: (childRunId, turn) => hub.cancel(childRunId, turn),
  };
}
