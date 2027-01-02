/**
 * agent-model-budget.ts —— 发送前上下文预算：超预算先压缩一次，压缩后仍超则抛容量错误。
 * 从 AgentRunner.callModelTurn 抽出；判断阈值与压缩回调的计费口径不变。
 */
import type { LLMMessage, ProviderDef, RunOptions, ToolDef } from '../../kernel/plugin-api';
import { ContextCapacityError, countMessageTokens, estimateTokens, modelOutputBudget } from './agent-runtime';
import { compactRequestFor, ephemeralMessagesFor } from './agent-model-plan';
import { resolveHarnessProfile } from './profile';
import type { RunMeter } from './agent-support';

export interface ContextBudgetInput {
  opts: RunOptions;
  provider: ProviderDef;
  model: string;
  history: LLMMessage[];
  systemPrompt: string;
  toolDefs: ToolDef[];
  schemas: { name: string; description?: string; parameters: unknown }[];
  meter: RunMeter;
  contextWindow: number;
  turn?: number;
  callableTools?: readonly string[];
}

/** 只在绑定了 runId 的正式运行时做预算；返回是否触发了压缩。 */
export async function compactBeforeCall(input: ContextBudgetInput): Promise<boolean> {
  const { opts, provider, model, history, schemas, meter, contextWindow } = input;
  if (!opts.runId) return false;
  const callableTools = input.callableTools ?? schemas.map((schema) => schema.name);
  const ephemeralTokensOf = (): number =>
    estimateTokens(JSON.stringify(ephemeralMessagesFor(opts, input.turn ?? 0, history, callableTools)));
  const toolTokens = estimateTokens(JSON.stringify(schemas));
  const ephemeralTokens = ephemeralTokensOf();
  const inputBudget = Math.max(0, contextWindow - modelOutputBudget(provider, model, contextWindow).limit);
  // freehand 只在硬窗口（含工具面）放不下时做一次 last-resort；预算内交给模型，
  // provider 报 overflow 再由调用方压缩重试。
  const modelPolicy = resolveHarnessProfile(opts.harnessProfile).contextPolicy === 'model';
  const compactAt = modelPolicy ? contextWindow : inputBudget;
  let compacted = false;
  let historyTokens = countMessageTokens(history, provider.tokenizer);
  if (historyTokens + toolTokens + ephemeralTokens > compactAt && opts.compactFn) {
    // compactHistory 把传入预算的 85% 作为历史上限（15% 留给摘要输出）。这里按
    // 「压缩后总占用（历史 + 工具面 + 临时上下文）必须回到 compactAt 内」反推预算，
    // 避免工具面把总量顶超时 compactHistory 却判定无需压缩、随后抛容量错误的死路。
    const historyBudget = Math.max(0, compactAt - toolTokens - ephemeralTokens);
    const result = await opts.compactFn(
      history,
      Math.max(1, Math.floor(historyBudget / 0.85)),
      opts.signal,
      (usage) => {
        meter.input += usage.input;
        meter.output += usage.output;
        meter.cost += usage.cost;
        opts.onUsage?.({ input: meter.input, output: meter.output, cost: meter.cost });
      },
      compactRequestFor(opts, input.systemPrompt, input.toolDefs),
    );
    history.splice(0, history.length, ...result);
    compacted = true;
    historyTokens = countMessageTokens(history, provider.tokenizer);
  }
  const finalEphemeralTokens = compacted ? ephemeralTokensOf() : ephemeralTokens;
  const actual = historyTokens + toolTokens + finalEphemeralTokens;
  if (actual > (modelPolicy ? contextWindow : inputBudget))
    throw new ContextCapacityError(actual, modelPolicy ? contextWindow : inputBudget);
  return compacted;
}
