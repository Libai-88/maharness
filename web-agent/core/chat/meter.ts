/**
 * 每轮计量表（meter）：把「还剩多少、花了多少、走了多久」作为运行时事实交给模型。
 *
 * 只追加在本次请求的尾部副本里，不写回 history、不进 checkpoint；默认关闭，
 * 由 A/B 决定是否默认开启。只给数字，不给「该收尾了」这类建议。
 */
import type { LLMMessage, ProviderDef } from '../../kernel/plugin-api';
import { countMessageTokens, DEFAULT_CONTEXT_TOKENS, estimateTokens } from '../../kernel/core-sdk/model';

export type MeterState = {
  turn: number;
  turnOffset?: number;
  maxTurns: number;
  history: LLMMessage[];
  schemas: { name: string; description: string; parameters: Record<string, unknown> }[];
  provider: ProviderDef;
  costUsd: number;
  budgetUsd?: number;
  toolCalls: number;
  startedAt?: number;
};

type ConfigSource = { config: { get<T>(key: string, fallback?: T): T } };

const compact = (value: number) => (value >= 1000 ? `${(value / 1000).toFixed(1)}k` : String(Math.round(value)));
const money = (value: number) => `$${value.toFixed(value < 0.1 ? 4 : 2)}`;
const duration = (ms: number) => `${Math.floor(ms / 60_000)}m${String(Math.floor((ms % 60_000) / 1000)).padStart(2, '0')}s`;

export function meterMessage(state: MeterState, kernel: ConfigSource, force?: boolean): LLMMessage | null {
  if (!(force ?? kernel.config.get<boolean>('agent.meter', false))) return null;
  const window = kernel.config.get<number>('context.maxTokens', DEFAULT_CONTEXT_TOKENS);
  const contextTokens = countMessageTokens(state.history, state.provider.tokenizer) + estimateTokens(JSON.stringify(state.schemas));
  const parts = [
    `第 ${state.turn + (state.turnOffset ?? 0)}/${state.maxTurns + (state.turnOffset ?? 0)} 轮`,
    `上下文 ${compact(contextTokens)}/${compact(window)} tokens`,
    `本 run 已花 ${money(state.costUsd)}${state.budgetUsd === undefined ? '' : ` / 预算 ${money(state.budgetUsd)}`}`,
    state.startedAt === undefined ? '' : `已用 ${duration(Date.now() - state.startedAt)}`,
    `工具调用 ${state.toolCalls} 次`,
  ].filter(Boolean);
  return {
    role: 'user',
    content: `环境状态（运行时事实，不是用户的新要求）：${parts.join('；')}。`,
    context: { id: 'runtime-meter', source: 'runtime-meter', scope: 'runtime', trust: 'core', retention: 'ephemeral' },
  };
}

/** 返回本次请求专用的 history 副本；关闭时原样返回，零拷贝零开销。force 优先于配置。 */
export function withMeter(history: LLMMessage[], state: MeterState, kernel: ConfigSource, force?: boolean): LLMMessage[] {
  const message = meterMessage(state, kernel, force);
  return message ? [...history, message] : history;
}
