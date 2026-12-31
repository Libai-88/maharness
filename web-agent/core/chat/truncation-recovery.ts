import type { AgentEvent, KernelLike, LLMMessage, RunOptions, ToolDef } from '../../kernel/plugin-api';
import type { RunMeter, RunStats } from './agent-support';
import { capabilityConflicts, selectedCapabilityNames } from './agent-runtime';
import type { ModelStream } from './agent-model-stream';

export interface EmptyTruncationInput {
  kernel: KernelLike;
  opts: RunOptions;
  traceId: string;
  turn: number;
  stream: ModelStream;
  meter: RunMeter;
  progress: { emptyTruncationRecoveries?: number; outputBudgetBoost?: number };
  history: LLMMessage[];
  runStats: RunStats;
  toolDefs: ToolDef[];
  restoredCost: number;
  syncHistory: () => void;
}

/** 判断是否为「纯推理/空输出触顶 maxTokens」：finish=length、无截断工具参数、正文为空（典型 reasoning 思考撑满）。 */
export function isEmptyOutputTruncation(stream: ModelStream): boolean {
  return stream.ending?.reason === 'length' && !stream.ending.toolCallsTruncated && stream.collected.length === 0 && !stream.text.trim();
}

/**
 * 思考耗尽 maxTokens 的产品级恢复（替代两次空截断即直接熔断杀 run）：
 * 注入「停止长篇推理、立即调用工具/输出修改」引导，并逐次提高下一轮 maxTokens 预算（受模型物理上限与窗口容量封顶）。
 * 最多恢复 2 次（第 3 次仍完全空输出才终止），并计入 meter 与 checkpoint，不污染正文截断计数 truncationsWithoutSave。
 */
export async function* recoverEmptyTruncation(input: EmptyTruncationInput): AsyncGenerator<AgentEvent, 'terminated' | 'continue'> {
  const { opts, progress, history, traceId, turn } = input;
  progress.emptyTruncationRecoveries = (progress.emptyTruncationRecoveries ?? 0) + 1;
  const n = progress.emptyTruncationRecoveries;
  if (n >= 3) {
    yield {
      type: 'error',
      error: '连续三次推理达到输出上限且未产出正文或工具调用，任务已中断。已保存的草稿可检查和下载。',
      kind: 'upstream',
      code: 'OUTPUT_TRUNCATED',
      stage: 'model',
    };
    return 'terminated';
  }
  const base = Math.max(typeof opts.maxTokens === 'number' && opts.maxTokens > 0 ? opts.maxTokens : 8192, 8192);
  progress.outputBudgetBoost = base * (n === 1 ? 2 : 4);
  history.push({
    role: 'user',
    content:
      '上一轮推理已达到当前输出 token 上限，但尚未产出正文或工具调用（思考被截断）。本轮已提高输出预算，请大幅收敛推理篇幅，' +
      '立即发起下一步工具调用（如读取相关源码、运行最小测试子集、编辑目标文件）或给出简洁结论，不要继续长篇思考。',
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
    ...input.runStats,
    costUsd: input.restoredCost + input.meter.cost,
    selectedCapabilities: selectedCapabilityNames(input.toolDefs),
    capabilityConflicts: capabilityConflicts(input.toolDefs),
  });
  yield { type: 'retry', reason: 'attempt', detail: '模型思考达到输出上限，已提高输出预算并提示收敛推理、立即行动' };
  return 'continue';
}
