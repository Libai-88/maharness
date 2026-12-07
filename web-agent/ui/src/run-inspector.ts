import type { ModelCall, ModelInput, RunArtifact, RunInfo, RunTool } from './run-api';
import { verificationLabel } from './run-status';

export type RunInspectorDetail = {
  children: RunInfo[];
  tools: RunTool[];
  inputs: ModelInput[];
  artifacts: RunArtifact[];
};

export type RunInspectorSummary = {
  ready: boolean;
  status: RunInfo['status'];
  verdict: string;
  claimedOnly: boolean;
  tools: {
    total: number;
    succeeded: number;
    failed: number;
    running: number;
    unknown: number;
  };
  sideEffects: {
    applied: number;
    notStarted: number;
    unknown: number;
    readOnly: number;
  };
  artifacts: number;
  children: number;
  calls: number;
  cost: number;
  rules?: {
    applied: number;
    ignored: number;
    conflicts: number;
  };
  capabilities?: {
    selected: number;
    tools: number;
    conflicts: number;
  };
  context?: {
    inputTokens: number;
    window: number;
    measurement?: 'estimated' | 'tokenizer';
  };
  resumedFromTurn?: number;
  lineage?: string;
  problem?: RunInfo['problem'];
  error?: string;
};

const hasSideEffect = (tool: RunTool): boolean =>
  tool.sideEffect === 'write' || tool.sideEffect === 'external' || tool.sideEffect === 'irreversible';

/** 把「已发生 / 未开始 / 未知 / 只读」分开，避免把未执行写成已执行。 */
function countSideEffects(tools: RunTool[]): RunInspectorSummary['sideEffects'] {
  const counts = { applied: 0, notStarted: 0, unknown: 0, readOnly: 0 };
  for (const tool of tools) {
    if (!hasSideEffect(tool)) counts.readOnly += 1;
    else if (tool.sideEffectOutcome === 'applied') counts.applied += 1;
    else if (tool.sideEffectOutcome === 'unknown') counts.unknown += 1;
    else counts.notStarted += 1;
  }
  return counts;
}

function countTools(tools: RunTool[]): RunInspectorSummary['tools'] {
  return {
    total: tools.length,
    succeeded: tools.filter((tool) => tool.status === 'succeeded').length,
    failed: tools.filter((tool) => tool.status === 'failed').length,
    running: tools.filter((tool) => tool.status === 'started').length,
    unknown: tools.filter((tool) => tool.status === 'unknown').length,
  };
}

function contextOf(inputs: ModelInput[]): Pick<RunInspectorSummary, 'context' | 'resumedFromTurn'> {
  const last = [...inputs].reverse().find((input) => input.usage !== undefined);
  const resumed = [...inputs]
    .reverse()
    .map((input) => input.diagnostics?.resumedFromTurn)
    .find((value) => value !== undefined);
  return {
    ...(last?.usage
      ? {
          context: {
            inputTokens: last.usage.inputTokens,
            window: last.usage.window,
            measurement: last.diagnostics?.measurement,
          },
        }
      : {}),
    ...(resumed === undefined ? {} : { resumedFromTurn: resumed }),
  };
}

function verdictOf(run: RunInfo): { verdict: string; claimedOnly: boolean } {
  const verified = verificationLabel(run.verification);
  if (verified !== '尚未验证') return { verdict: verified, claimedOnly: false };
  if (run.status === 'completed') return { verdict: '模型完成，未机器验收', claimedOnly: true };
  if (run.status === 'failed') return { verdict: '失败，未记录机器验收', claimedOnly: false };
  return { verdict: verified, claimedOnly: false };
}

function lineageOf(run: RunInfo): string | undefined {
  const short = (id: string) => id.slice(0, 8);
  if (run.parentId) return `子运行 · 父 ${short(run.parentId)}`;
  if (run.reworkOfRunId) return `重做自 ${short(run.reworkOfRunId)}`;
  if (run.origin?.kind === 'automation') return '来源：自动化';
  if (run.origin?.kind === 'item') return '来源：待办';
  return undefined;
}

/** 把一次 run 的账本收成检查器摘要；只读、无副作用，便于单测与复用。 */
export function summarizeRun(run: RunInfo, detail?: RunInspectorDetail, calls: ModelCall[] = []): RunInspectorSummary {
  const tools = detail?.tools ?? [];
  const inputs = detail?.inputs ?? [];
  const { verdict, claimedOnly } = verdictOf(run);
  return {
    ready: detail !== undefined,
    status: run.status,
    verdict,
    claimedOnly,
    tools: countTools(tools),
    sideEffects: countSideEffects(tools),
    artifacts: detail?.artifacts.length ?? 0,
    children: detail?.children.length ?? 0,
    calls: calls.length,
    cost: run.cost,
    lineage: lineageOf(run),
    ...(run.ruleResolution
      ? {
          rules: {
            applied: run.ruleResolution.applied.length,
            ignored: run.ruleResolution.ignored.length,
            conflicts: run.ruleResolution.conflicts.length,
          },
        }
      : {}),
    ...(run.capabilityResolution
      ? {
          capabilities: {
            selected: run.capabilityResolution.selected.length,
            tools: run.capabilityResolution.tools.length,
            conflicts: run.capabilityResolution.conflicts.length,
          },
        }
      : {}),
    ...contextOf(inputs),
    ...(run.problem ? { problem: run.problem } : {}),
    ...(run.error ? { error: run.error } : {}),
  };
}
