/**
 * 模型默认偏好解析：把「用户选择 / 手动锁定」收敛成可预测的有效值。
 * 原则：auto 跟随模型能力与上游识别；旧版手动 context.maxTokens 不被覆盖。
 */
import type { ContextPreset, ReasoningEffortChoice } from '../../contracts/api';

const CONTEXT_PRESETS: readonly ContextPreset[] = ['auto', 'standard', 'long', 'max', 'custom'];
const REASONING_CHOICES: readonly ReasoningEffortChoice[] = ['auto', 'none', 'low', 'medium', 'high'];

const STANDARD_CONTEXT_TOKENS = 32_000;
const LONG_CONTEXT_TOKENS = 128_000;
const FALLBACK_CONTEXT_TOKENS = 60_000;
const MIN_CONTEXT_TOKENS = 1_024;
const MAX_CONTEXT_TOKENS = 2_000_000;

export interface ConfigLike {
  get<T>(key: string, fallback?: T): T;
  snapshot?: () => Record<string, unknown>;
}

export function isContextPreset(value: unknown): value is ContextPreset {
  return typeof value === 'string' && (CONTEXT_PRESETS as readonly string[]).includes(value);
}

export function isReasoningChoice(value: unknown): value is ReasoningEffortChoice {
  return typeof value === 'string' && (REASONING_CHOICES as readonly string[]).includes(value);
}

/** 旧配置若只写过 context.maxTokens、没写过 preset，则视为手动作业 custom。 */
export function configuredContextPreset(config: ConfigLike): ContextPreset {
  const raw = config.get<unknown>('context.preset', undefined);
  if (isContextPreset(raw)) return raw;
  const context = config.snapshot?.().context;
  if (context && typeof context === 'object' && Object.hasOwn(context as object, 'maxTokens')) return 'custom';
  return 'auto';
}

export function configuredReasoningChoice(config: ConfigLike): ReasoningEffortChoice {
  const raw = config.get<unknown>('agent.reasoningEffort', 'auto');
  return isReasoningChoice(raw) ? raw : 'auto';
}

function clampContext(value: number): number {
  if (!Number.isFinite(value) || value <= 0) return FALLBACK_CONTEXT_TOKENS;
  return Math.max(MIN_CONTEXT_TOKENS, Math.min(MAX_CONTEXT_TOKENS, Math.floor(value)));
}

function presetTokens(preset: ContextPreset, configuredMax: number, modelWindow?: number): number {
  const usableWindow = modelWindow && Number.isFinite(modelWindow) && modelWindow > 0 ? modelWindow : undefined;
  switch (preset) {
    case 'standard':
      return Math.min(STANDARD_CONTEXT_TOKENS, usableWindow ?? STANDARD_CONTEXT_TOKENS);
    case 'long':
      return Math.min(LONG_CONTEXT_TOKENS, usableWindow ?? LONG_CONTEXT_TOKENS);
    case 'max':
    case 'auto':
      return usableWindow ?? clampContext(configuredMax || FALLBACK_CONTEXT_TOKENS);
    case 'custom':
      return Math.min(clampContext(configuredMax), usableWindow ?? Number.POSITIVE_INFINITY);
  }
}

export interface ContextWindowInput {
  modelWindow?: number;
  configuredMax: number;
  configuredPreset: ContextPreset;
  /** 单次/会话级覆盖：数字表示自定义 token，字符串表示预设档位。 */
  override?: ContextPreset | number;
}

/**
 * 有效上下文窗口：显式覆盖 > 配置 preset > 模型窗口/兜底。
 * 无论来源如何，都不会超过上游识别到的模型窗口。
 */
export function resolveEffectiveContextWindow(input: ContextWindowInput): number {
  const modelWindow = input.modelWindow && Number.isFinite(input.modelWindow) && input.modelWindow > 0 ? input.modelWindow : undefined;
  if (typeof input.override === 'number') {
    return clampContext(Math.min(input.override, modelWindow ?? Number.POSITIVE_INFINITY));
  }
  const preset = isContextPreset(input.override) ? input.override : input.configuredPreset;
  return clampContext(presetTokens(preset, input.configuredMax, modelWindow));
}

export interface ReasoningCapability {
  reasoning?: boolean;
}

/** 选择 → ChatOptions.reasoningEffort；auto 与不支持推理的模型返回 undefined（不发送多余字段）。 */
export function resolveReasoningEffort(
  choice: ReasoningEffortChoice | undefined,
  capability?: ReasoningCapability,
): 'none' | 'low' | 'medium' | 'high' | undefined {
  if (!choice || choice === 'auto') return undefined;
  if (choice === 'none') return capability?.reasoning === true ? 'none' : undefined;
  if (capability?.reasoning === false) return undefined;
  return choice;
}

/** 给模型卡生成不超过窗口的动态上下文档位。 */
export function contextChoicesForWindow(modelWindow?: number): { value: Exclude<ContextPreset, 'custom'>; label: string }[] {
  const window = modelWindow && Number.isFinite(modelWindow) && modelWindow > 0 ? modelWindow : undefined;
  const choices: { value: Exclude<ContextPreset, 'custom'>; label: string }[] = [
    { value: 'auto', label: window ? `自动（${Math.round(window / 1000)}K）` : '自动' },
  ];
  if (window && window >= STANDARD_CONTEXT_TOKENS) choices.push({ value: 'standard', label: '标准 32K' });
  if (window && window >= LONG_CONTEXT_TOKENS) choices.push({ value: 'long', label: '长上下文 128K' });
  if (window && window > STANDARD_CONTEXT_TOKENS) choices.push({ value: 'max', label: '最大' });
  return choices;
}
