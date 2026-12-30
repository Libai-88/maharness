/** 设置页 PATCH /api/config 的模型偏好校验：独立成文件，避免路由处理函数继续膨胀。 */
import type { ContextPreset, ReasoningEffortChoice } from '../../contracts/api';
import { isContextPreset, isReasoningChoice, configuredReasoningChoice } from '../usecases/model-defaults';

interface PreferenceConfig {
  get<T>(key: string, fallback?: T): T;
}

export function applyModelPreferenceChanges(
  config: PreferenceConfig,
  context: { preset?: unknown; maxTokens?: unknown } | undefined,
  agent: { reasoningEffort?: unknown; codeModeEnabled?: unknown } | undefined,
  persist: (key: string, value: unknown) => void,
): void {
  if (context?.preset !== undefined) {
    if (!isContextPreset(context.preset)) throw new Error('context.preset 只能是 auto、standard、long、max 或 custom');
    persist('context.preset', context.preset as ContextPreset);
  }
  if (context?.maxTokens !== undefined) {
    persist('context.maxTokens', Math.max(2000, Math.min(200_000, Number(context.maxTokens))));
    if (context.preset === undefined && config.get('context.preset', undefined) === undefined) persist('context.preset', 'custom');
  }
  if (agent?.reasoningEffort !== undefined) {
    if (!isReasoningChoice(agent.reasoningEffort)) throw new Error('agent.reasoningEffort 只能是 auto、none、low、medium 或 high');
    persist('agent.reasoningEffort', agent.reasoningEffort as ReasoningEffortChoice);
  }
  if (agent?.codeModeEnabled !== undefined) {
    if (typeof agent.codeModeEnabled !== 'boolean') throw new Error('agent.codeModeEnabled 须为布尔值');
    persist('codeMode.enabled', agent.codeModeEnabled);
  }
}

/** GET /api/config 的 agent 段视图（独立归口，避免路由函数行数继续膨胀）。 */
export function readAgentConfig(config: Parameters<typeof configuredReasoningChoice>[0] & PreferenceConfig) {
  return {
    maxTurns: config.get<number>('agent.maxTurns', 30),
    reasoningEffort: configuredReasoningChoice(config),
    modelRouting: config.get<Record<string, string>>('agent.modelRouting', {}),
    fallbackProviders: config.get<string[]>('agent.fallbackProviders', []),
    codeModeEnabled: config.get<boolean>('codeMode.enabled', false),
  };
}
