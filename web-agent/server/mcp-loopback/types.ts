import type { ToolResult } from '../../kernel/plugin-api';

/** 外部链最大嵌套深度：父轮次=1，最多再派生 1 层（低于内部 4 层）。 */
export const LOOPBACK_MAX_DEPTH = 2;

export type LoopbackPrincipalRole = 'owner' | 'developer' | 'readonly';

/** 一个父轮次的绑定：会话/任务/工作区/轮次与祖先链全部来自宿主，不接受客户端伪造。 */
export interface LoopbackTurnBinding {
  tenantId: string;
  sessionId: string;
  runId: string;
  workspaceId: string;
  parentRunId?: string;
  /** 外部链层数：1 = 主入口轮次，2 = 允许的最深一层。 */
  depth: number;
  /** 祖先链（会话/任务 id）；拒绝回派到已出现过的节点。 */
  ancestors: string[];
  principalRole?: LoopbackPrincipalRole;
}

export interface LoopbackIssuedTurn {
  turnRef: string;
  credential: string;
  endpoint: string;
  expiresAt: number;
  binding: LoopbackTurnBinding;
}

export interface LoopbackTurnSnapshot {
  turnRef: string;
  binding: LoopbackTurnBinding;
  readOnly: boolean;
  expiresAt: number;
  revokedAt?: number;
  revokeReason?: string;
  childRunIds: string[];
}

/** 工具执行期拿到的只读上下文 + 子任务登记入口。 */
export interface LoopbackTurnCall {
  turnRef: string;
  binding: LoopbackTurnBinding;
  readOnly: boolean;
  trackChild(childRunId: string): void;
  children(): string[];
}

export interface LoopbackSubagentOutcome {
  status: string;
  answer?: string;
  error?: string;
}

export type LoopbackSpawnResult = { ok: true; childRunId: string } | { ok: false; error: string };

export interface LoopbackToolDeps {
  searchMaterials(input: { query: string; limit?: number }, turn: LoopbackTurnCall): Promise<ToolResult>;
  getSkill(input: { name: string }, turn: LoopbackTurnCall): Promise<ToolResult>;
  spawnSubagent(input: { objective: string; instructions?: string }, turn: LoopbackTurnCall): Promise<LoopbackSpawnResult>;
  waitSubagent(input: { childRunId: string; timeoutMs?: number }, turn: LoopbackTurnCall): Promise<LoopbackSubagentOutcome>;
  cancelSubagent(childRunId: string, turn: LoopbackTurnCall): Promise<void>;
  /** 未来写工具的逐项审批入口；缺省或返回 false 一律拒绝。 */
  approveWriteTool?(input: { name: string; args: unknown; turn: LoopbackTurnBinding }): Promise<boolean> | boolean;
}
