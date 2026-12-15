/** 单次并行任务的最大子任务数（认知资源配额：并行不等于无限） */
export const MAX_PARALLEL = 8;
export const MAX_PARALLEL_ACTIVE = MAX_PARALLEL * 2;

export interface ParallelTaskResult {
  taskId: string;
  objective: string;
  ok: boolean;
  cost?: number;
  tokensIn?: number;
  tokensOut?: number;
  cancelled?: boolean;
  [key: string]: unknown;
}

export interface ParallelAggregate {
  results: ParallelTaskResult[];
  completed: number;
  failed: number;
  cancelled: number;
  status: 'completed' | 'partial' | 'failed';
  subagentCost: { cost: number; tokensIn: number; tokensOut: number };
}

export interface ParallelTaskSpec {
  plugins?: string[];
  id?: string;
  objective: string;
  tools?: string;
  dependsOn?: string[];
  publish?: boolean;
}

export interface NormalizedParallelTask {
  plugins?: string[];
  id: string;
  objective: string;
  tools?: string;
  dependsOn: string[];
  publish: boolean;
  index: number;
}

export type ProgressPhase = 'start' | 'done' | 'fail';
export type ProgressExtra = { sessionId?: string; total?: number; index?: number };

export interface Blackboard {
  put(sessionId: string, key: string, value: unknown, tags?: string[], tenantId?: string): unknown;
}
