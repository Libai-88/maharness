/** SWE-bench Verified 分层抽样与评测公共类型（绝不向 Agent 暴露 patch / test_patch 金标） */

export type SweOutcome = 'resolved' | 'failed' | 'infra_blocked';

/** 公开给 Agent 的题目视图（严格不含 patch 与 test_patch） */
export interface SwePublicTask {
  instanceId: string;
  repo: string;
  baseCommit: string;
  environmentSetupCommit: string;
  difficulty: string;
  problemStatement: string;
  failToPass: string[];
  passToPass: string[];
}

/** 抽样清单条目：公开元数据与分层信息（无金标补丁） */
export interface SweSampleEntry {
  instanceId: string;
  repo: string;
  baseCommit: string;
  environmentSetupCommit: string;
  difficulty: string;
  stratumKey: string;
  failToPass: string[];
  passToPass: string[];
}

/** 内部评测记录（只存内存/沙箱外评测目录，绝不复制进 Agent 工作区） */
export interface SweInternalInstance extends SweSampleEntry {
  problemStatement: string;
  hintsText: string;
  patch: string;
  testPatch: string;
}

export interface SweGradeResult {
  outcome: SweOutcome;
  reason: string;
  failToPassPassed: string[];
  failToPassMissing: string[];
  passToPassPassed: string[];
  passToPassMissing: string[];
  testsExecuted: number;
  exitCode: number | null;
  timedOut: boolean;
  durationMs: number;
  stdoutTail: string;
  stderrTail: string;
}

export interface SweSummary {
  total: number;
  resolved: number;
  failed: number;
  infraBlocked: number;
  /** 口径一：全抽样分母通过率 */
  resolveRateAll: number;
  /** 口径二：剔除 infra_blocked 后的可运行子集通过率 */
  resolveRateExcludingInfra: number;
  /** 金标环境可运行子集（若做了金标对照）分母通过率 */
  resolveRateOnGoldRunnable?: number;
  goldRunnableCount?: number;
  byRepo: Record<string, { total: number; resolved: number; infraBlocked: number }>;
}
