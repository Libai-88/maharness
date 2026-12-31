/**
 * agent-model-settle.ts —— 一次模型调用结束后的用量入账与截断续跑判定。
 * 从 AgentRunner.callModelTurn 抽出：只搬代码，不改结算顺序与事件文案。
 */
import type { AgentEvent, ChatCachePlan, KernelLike, LLMMessage, RunOptions, StepHandle } from '../../kernel/plugin-api';
import { capabilityConflicts, selectedCapabilityNames } from './agent-runtime';
import { estimateCost } from './provider';
import { isEmptyOutputTruncation, recoverEmptyTruncation } from './truncation-recovery';
import { accountModelCache, cacheTraceFields } from './cache/settle-accounting';
import type { RunMeter, RunStats } from './agent-support';
import type { ModelStream } from './agent-model-stream';

export interface ModelSettleInput {
  kernel: KernelLike;
  opts: RunOptions;
  traceId: string;
  turn: number;
  activeProvider: Parameters<typeof estimateCost>[0];
  activeModel: string;
  stream: ModelStream;
  meter: RunMeter;
  progress: {
    runReasoning: string;
    truncationsWithoutSave: number;
    continuedAnswer: string;
    emptyTruncationRecoveries?: number;
    outputBudgetBoost?: number;
  };
  step: Pick<StepHandle, 'finish'>;
  reportUsageStatus: (status: 'reported' | 'estimated' | 'unknown') => void;
  cachePlan?: ChatCachePlan;
}

/** 用量入账 + 缓存命中统计 + trace 收尾；返回本次成本供调用方使用。 */
export function settleModelUsage(input: ModelSettleInput): { tIn: number; tOut: number; cost: number } {
  const { kernel, opts, stream, meter, progress, step, activeProvider, activeModel } = input;
  const tIn = stream.usage?.input ?? 0;
  input.reportUsageStatus(stream.usage && !stream.usage.incomplete ? (stream.usage.estimated ? 'estimated' : 'reported') : 'unknown');
  const tOut = stream.usage?.output ?? 0;
  meter.input += tIn;
  meter.output += tOut;
  // L3 真实命中核算先算：有 provider 反馈时按真实缓存价入账，预算/展示不再按全价高估；
  // absent / 无 usage 时仍回退全价估算，保持旧口径兼容。
  const cacheMeta = accountModelCache({
    kernel,
    activeProvider,
    activeModel,
    tIn,
    tOut,
    usage: stream.usage,
    ...(input.cachePlan ? { cachePlan: input.cachePlan } : {}),
  });
  const cost = cacheMeta?.feedback === 'reported' ? cacheMeta.actualCost : estimateCost(activeProvider, tIn, tOut, activeModel);
  meter.cost += cost;
  opts.onUsage?.({ input: meter.input, output: meter.output, cost: meter.cost });
  progress.runReasoning += stream.reasoning;
  step.finish({
    // failover 可能已切换 Provider/model；Trace 必须反映最终实际调用线路。
    name: `${activeProvider.id}/${activeModel}`,
    outputSummary: stream.text.slice(0, 200),
    tokensIn: tIn,
    tokensOut: tOut,
    tokensCached: stream.usage?.cachedInput,
    cost,
    ...(stream.usage?.cachedInput != null ? { cacheLayer: 'L3' as const } : {}),
    ...cacheTraceFields(cacheMeta, input.cachePlan),
  });
  return { tIn, tOut, cost };
}

export interface TruncationInput extends Omit<ModelSettleInput, 'step' | 'reportUsageStatus'> {
  history: LLMMessage[];
  runStats: RunStats;
  toolDefs: Parameters<typeof selectedCapabilityNames>[0];
  restoredCost: number;
  syncHistory: () => void;
}

/**
 * finish_reason=length 时：把已产出片段挂进历史、注入续写提醒、落断点。
 * 返回 null 表示不是截断；否则返回本轮 run 的下一步。
 */
export async function* continueIfTruncated(input: TruncationInput): AsyncGenerator<AgentEvent, 'terminated' | 'continue' | null> {
  const { opts, stream, history, progress, meter, runStats, toolDefs, traceId, turn } = input;
  if (stream.ending?.reason !== 'length') {
    progress.outputBudgetBoost = undefined;
    progress.emptyTruncationRecoveries = 0;
    return null;
  }
  if (isEmptyOutputTruncation(stream)) return yield* recoverEmptyTruncation(input);
  progress.truncationsWithoutSave++;
  if (!stream.ending.toolCallsTruncated && stream.text) {
    progress.continuedAnswer += stream.text;
    history.push({
      role: 'assistant',
      content: stream.text,
      context: {
        id: `fragment:${traceId}:${(opts.turnOffset ?? 0) + turn}`,
        source: 'response-fragment',
        scope: 'run',
        trust: 'reference',
        retention: 'required',
      },
    });
  }
  history.push({
    role: 'user',
    content: stream.ending.toolCallsTruncated
      ? '上次工具参数达到输出上限，未执行任何工具。请提交更小的完整调用；长文档可分段保存草稿，勿重发整篇大参数。'
      : '上次正文达到输出上限，内容尚未完成。请从断点继续，不重复已有内容；长文档可先分段保存草稿。',
    context: {
      id: `integrity:${traceId}:${(opts.turnOffset ?? 0) + turn}`,
      source: 'response-integrity',
      scope: 'run',
      trust: 'core',
      retention: 'required',
    },
  });
  input.syncHistory();
  await opts.onCheckpoint?.((opts.turnOffset ?? 0) + turn, history, {
    ...runStats,
    costUsd: input.restoredCost + meter.cost,
    selectedCapabilities: selectedCapabilityNames(toolDefs),
    capabilityConflicts: capabilityConflicts(toolDefs),
  });
  if (progress.truncationsWithoutSave >= 2) {
    yield {
      type: 'error',
      error: '连续两次输出达到上限且未保存新内容，任务已中断。已保存的草稿可检查和下载。',
      kind: 'upstream',
      code: 'OUTPUT_TRUNCATED',
      stage: 'model',
    };
    return 'terminated';
  }
  yield { type: 'retry', reason: 'attempt', detail: '内容尚未完成，正在接续；工具参数将拆小后重新提交' };
  return 'continue';
}
