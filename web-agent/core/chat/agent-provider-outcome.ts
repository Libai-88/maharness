/**
 * agent-provider-outcome.ts —— 一条 provider 线路失败后的健康记录与 failover 切换。
 * 从 AgentRunner.callModelTurn 的 provider 循环抽出；事件文案与熔断参数不变。
 */
import type { AgentEvent, KernelLike, PluginBus, ProviderDef, RunOptions, StepHandle, TraceStepInit } from '../../kernel/plugin-api';
import { resolveFallbackModel } from './agent-support';
import { isAbortError, TaskStoppedError, noteProviderFailure, noteProviderSuccess } from './provider-health';
import { noteProviderResponseOk } from './provider-rate-limit';
import type { ModelStream } from './agent-model-stream';

export interface CircuitInput {
  opts: RunOptions;
  traceId: string;
  turn: number;
  providerChain: ProviderDef[];
  pi: number;
  activeProvider: ProviderDef;
  trace: { startStep: (init: TraceStepInit) => Pick<StepHandle, 'finish'> };
}

/** provider 熔断冷却中：还有备用就跳过并提示，没有就把错误抛给外层。返回 true 表示已跳过。 */
export function* circuitOpen(input: CircuitInput): Generator<AgentEvent, boolean> {
  const { opts, activeProvider, providerChain, pi, trace, traceId, turn } = input;
  trace
    .startStep({ traceId, turn, parentId: opts.parentStepId, type: 'system', name: 'provider-circuit-open' })
    .finish({ outputSummary: `${activeProvider.id} 连续瞬时失败，冷却中，跳过本次请求` });
  if (pi >= providerChain.length - 1) throw new Error(`Provider ${activeProvider.id} 熔断冷却中`);
  const nextProvider = providerChain[pi + 1];
  yield {
    type: 'retry',
    reason: 'failover',
    detail: `${activeProvider.label || activeProvider.id} 暂时熔断，换 ${nextProvider.label || nextProvider.id}`,
  };
  return true;
}

/** 成功调用后清除该 provider 的异常状态；确实清过才广播。 */
export function noteProviderHealthy(bus: PluginBus, providerId: string): void {
  noteProviderResponseOk(providerId);
  if (noteProviderSuccess(providerId)) bus.emit({ type: 'provider.ok', data: { providerId }, ts: Date.now() });
}

export interface ProviderFailureInput {
  kernel: KernelLike;
  bus: PluginBus;
  opts: RunOptions;
  traceId: string;
  turn: number;
  providerChain: ProviderDef[];
  pi: number;
  activeProvider: ProviderDef;
  model: string;
  lastErr: unknown;
  stream: ModelStream;
  trace: { startStep: (init: TraceStepInit) => Pick<StepHandle, 'finish'> };
}

/**
 * 该 provider 重试耗尽：记健康、广播；还有备用则切线路，没有则把 lastErr 抛给外层。
 * 返回即表示已切到下一个 provider，调用方继续循环即可。
 */
export async function* reportProviderFailure(input: ProviderFailureInput): AsyncGenerator<AgentEvent, void> {
  const { opts, activeProvider, lastErr, stream, trace, traceId, turn, providerChain, pi } = input;
  if (opts.signal?.aborted || isAbortError(lastErr)) throw new TaskStoppedError('已停止');
  const health = noteProviderFailure(activeProvider.id, lastErr, {
    threshold: input.kernel.config.get<number>('provider.circuitBreakerThreshold', 3),
    resetMs: input.kernel.config.get<number>('provider.circuitBreakerResetMs', 60_000),
  });
  if (health)
    input.bus.emit({
      type: 'provider.error',
      data: {
        providerId: activeProvider.id,
        providerLabel: activeProvider.label,
        authFailed: health.authFailed,
        error: health.lastError,
      },
      ts: Date.now(),
    });
  if (pi >= providerChain.length - 1) throw lastErr; // 全部 provider 失败：抛给外层终止本轮
  // 备用路径：同样先重置状态（换 provider 从头开始）+ retry 事件，再记录切换（可观察）。
  stream.clearResponse();
  const nextProvider = providerChain[pi + 1];
  const nextModel = resolveFallbackModel(nextProvider, input.model);
  yield {
    type: 'retry',
    reason: 'failover',
    detail: `${activeProvider.label || activeProvider.id} 这条路走不通，换 ${nextProvider.label || nextProvider.id} 再说一遍`,
  };
  trace
    .startStep({ traceId, turn, attempt: pi + 1, parentId: opts.parentStepId, type: 'system', name: 'failover' })
    .finish({ outputSummary: `${activeProvider.id} 连续失败，切换备用 ${nextProvider.id}（模型 → ${nextModel}）` });
}
