// server/run-types.ts —— 运行服务的绑定、错误与环境契约（从 run-service.ts 拆出）
import type { AgentLoop, RunOptions } from '../kernel/loop';
import type { RunRecord } from '../kernel/run';
import type { Session } from '../kernel/types';
import type { ToolDef } from '../kernel/types';
import type { TaskPluginService } from '../kernel/task-plugins';
import type { RunEnvironmentStore } from './store/ports';

export class RunError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

export interface RunEnvironment {
  plugins?: TaskPluginService;
  store: RunEnvironmentStore;
  prepare(record: RunRecord): RunOptions;
  historyArchive?: boolean;
  runner(): AgentLoop | undefined;
  workspace(tenantId: string): string;
  projectRoot?: string;
  provider(session: Session, providerId?: string): { id: string; model: string } | undefined;
  tools?(): ToolDef[];
  /** 工作区允许的插件依赖；full 的插件开发授权按此清单放开，而不是任意安装。 */
  pluginDependencies?(): string[];
  maxDepth?: number;
  executionSlots?: number;
}
