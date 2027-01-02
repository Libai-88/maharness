/**
 * kernel/compat-profile.ts —— 全供应商请求/工具兼容画像（纯函数，零依赖）。
 *
 * 目标：未知模型或第三方 OpenAI 兼容网关不必因为「不是自家协议」就吃 400 或工具 schema 被拒。
 * 事实源优先级：模型级手填覆盖 > 协议/供应商内置默认。所有字段保守取值，只在有把握时放开。
 */

export type CompatSchemaMode = 'full' | 'portable' | 'minimal';
export type CompatResponseFormatMode = 'json_schema' | 'json_object' | 'none';
export type CompatMaxTokensField = 'max_tokens' | 'max_completion_tokens';

/** 模型画像里可持久化的兼容覆盖字段（全部可选）。 */
export interface CompatProfileOverride {
  schemaMode?: CompatSchemaMode;
  toolNameMaxLength?: number;
  toolDescriptionMaxLength?: number;
  maxTokensField?: CompatMaxTokensField;
  supportsStreamUsage?: boolean;
  supportsTemperature?: boolean;
  supportsReasoningEffort?: boolean;
  responseFormat?: CompatResponseFormatMode;
  supportsToolChoice?: boolean;
  supportsParallelToolCalls?: boolean;
  supportsStrictSchema?: boolean;
}

export interface ResolvedCompatProfile {
  protocol: string;
  source: 'inferred' | 'override';
  schemaMode: CompatSchemaMode;
  toolNameMaxLength: number;
  toolDescriptionMaxLength: number;
  maxTokensField: CompatMaxTokensField;
  supportsStreamUsage: boolean;
  supportsTemperature: boolean;
  supportsReasoningEffort: boolean;
  responseFormat: CompatResponseFormatMode;
  supportsToolChoice: boolean;
  supportsParallelToolCalls: boolean;
  supportsStrictSchema: boolean;
}

const SCHEMA_MODES: readonly CompatSchemaMode[] = ['full', 'portable', 'minimal'];
const RESPONSE_MODES: readonly CompatResponseFormatMode[] = ['json_schema', 'json_object', 'none'];
const TOKEN_FIELDS: readonly CompatMaxTokensField[] = ['max_tokens', 'max_completion_tokens'];
const BOOLEAN_KEYS = [
  'supportsStreamUsage',
  'supportsTemperature',
  'supportsReasoningEffort',
  'supportsToolChoice',
  'supportsParallelToolCalls',
  'supportsStrictSchema',
] as const;
const ALLOWED_KEYS = new Set<string>([
  'schemaMode',
  'toolNameMaxLength',
  'toolDescriptionMaxLength',
  'maxTokensField',
  'responseFormat',
  ...BOOLEAN_KEYS,
]);

const STRICT_PROVIDERS = new Set(['openai', 'azure', 'azure-openai']);
const KNOWN_OPENAI_COMPAT = new Set([
  'deepseek',
  'dashscope',
  'aliyun',
  'bailian',
  'moonshot',
  'kimi',
  'zhipu',
  'z.ai',
  'minimax',
  'xai',
  'groq',
  'mistral',
  'openrouter',
  'siliconflow',
  'volcengine',
  'ark',
  'byteplus',
  'together',
  'fireworks',
  'perplexity',
  'stepfun',
  'baichuan',
]);

function defaultSchemaMode(protocol: string, providerId: string): CompatSchemaMode {
  if (protocol === 'gemini') return 'minimal';
  if (protocol === 'anthropic' || protocol === 'ollama') return 'portable';
  return STRICT_PROVIDERS.has(providerId) ? 'full' : 'portable';
}

function defaultResponseFormat(protocol: string, providerId: string): CompatResponseFormatMode {
  if (protocol === 'anthropic' || protocol === 'ollama') return 'none';
  if (STRICT_PROVIDERS.has(providerId)) return 'json_schema';
  if (protocol === 'gemini') return 'json_schema';
  return 'json_object';
}

function defaultProfile(protocol: string, providerId: string, modelId: string): ResolvedCompatProfile {
  const isStrict = STRICT_PROVIDERS.has(providerId) && protocol === 'openai';
  const knownCompat = KNOWN_OPENAI_COMPAT.has(providerId);
  const modernReasoning = isStrict && /^(o[134]|gpt-5)/i.test(modelId);
  return {
    protocol,
    source: 'inferred',
    schemaMode: defaultSchemaMode(protocol, providerId),
    toolNameMaxLength: 64,
    toolDescriptionMaxLength: 1024,
    maxTokensField: modernReasoning ? 'max_completion_tokens' : 'max_tokens',
    // 第三方网关未必认识 stream_options；已知支持的境内/主流厂商才默认跟随官方口径。
    supportsStreamUsage: protocol === 'openai' && (isStrict || knownCompat),
    supportsTemperature: true,
    // 只有显式传入 reasoningEffort 才会下发；被旧网关拒绝时由统一字段降级自动剥离并记忆。
    supportsReasoningEffort: protocol === 'openai',
    responseFormat: defaultResponseFormat(protocol, providerId),
    supportsToolChoice: protocol !== 'ollama',
    supportsParallelToolCalls: protocol !== 'ollama',
    supportsStrictSchema: isStrict,
  };
}

function error(message: string): { ok: false; error: string } {
  return { ok: false, error: message };
}

function validNumber(value: unknown, min: number, max: number): boolean {
  return typeof value === 'number' && Number.isInteger(value) && value >= min && value <= max;
}

/** 校验模型画像提交的兼容覆盖字段；返回清理后的对象（空对象视为 null=恢复自动推断）。 */
export function validateCompatProfile(value: unknown): { ok: true; value: CompatProfileOverride | null } | { ok: false; error: string } {
  if (value === undefined) return { ok: false, error: 'compatProfile 缺失' };
  if (value === null) return { ok: true, value: null };
  if (typeof value !== 'object' || Array.isArray(value)) return error('compatProfile 必须是对象或 null');
  const raw = value as Record<string, unknown>;
  for (const key of Object.keys(raw)) if (!ALLOWED_KEYS.has(key)) return error(`compatProfile 包含未知字段: ${key}`);
  const out: CompatProfileOverride = {};
  if (raw.schemaMode !== undefined) {
    if (!SCHEMA_MODES.includes(raw.schemaMode as CompatSchemaMode))
      return error('compatProfile.schemaMode 必须是 full / portable / minimal');
    out.schemaMode = raw.schemaMode as CompatSchemaMode;
  }
  if (raw.responseFormat !== undefined) {
    if (!RESPONSE_MODES.includes(raw.responseFormat as CompatResponseFormatMode))
      return error('compatProfile.responseFormat 必须是 json_schema / json_object / none');
    out.responseFormat = raw.responseFormat as CompatResponseFormatMode;
  }
  if (raw.maxTokensField !== undefined) {
    if (!TOKEN_FIELDS.includes(raw.maxTokensField as CompatMaxTokensField))
      return error('compatProfile.maxTokensField 必须是 max_tokens / max_completion_tokens');
    out.maxTokensField = raw.maxTokensField as CompatMaxTokensField;
  }
  if (raw.toolNameMaxLength !== undefined) {
    if (!validNumber(raw.toolNameMaxLength, 16, 128)) return error('compatProfile.toolNameMaxLength 必须是 16..128 的整数');
    out.toolNameMaxLength = raw.toolNameMaxLength as number;
  }
  if (raw.toolDescriptionMaxLength !== undefined) {
    if (!validNumber(raw.toolDescriptionMaxLength, 64, 4096)) return error('compatProfile.toolDescriptionMaxLength 必须是 64..4096 的整数');
    out.toolDescriptionMaxLength = raw.toolDescriptionMaxLength as number;
  }
  for (const key of BOOLEAN_KEYS) {
    if (raw[key] === undefined) continue;
    if (typeof raw[key] !== 'boolean') return error(`compatProfile.${key} 必须是布尔值`);
    out[key] = raw[key] as boolean;
  }
  return { ok: true, value: Object.keys(out).length ? out : null };
}

function applyOverride(base: ResolvedCompatProfile, override?: CompatProfileOverride | null): ResolvedCompatProfile {
  if (!override) return base;
  const merged: ResolvedCompatProfile = { ...base, source: 'override' };
  for (const key of ALLOWED_KEYS) {
    const value = (override as Record<string, unknown>)[key];
    if (value !== undefined) (merged as unknown as Record<string, unknown>)[key] = value;
  }
  return merged;
}

/** 解析最终生效画像：协议/供应商默认 + 模型级覆盖。 */
export function resolveCompatProfile(
  protocol: string,
  providerId: string,
  modelId: string,
  override?: CompatProfileOverride | null,
): ResolvedCompatProfile {
  const proto = String(protocol || 'openai').toLowerCase();
  const provider = String(providerId || '')
    .trim()
    .toLowerCase();
  return applyOverride(defaultProfile(proto, provider, String(modelId || '')), override);
}

/** 给设置页/诊断展示的简要摘要。 */
export function compatProfileSummary(profile: ResolvedCompatProfile): string {
  return `${profile.schemaMode} schema / ${profile.maxTokensField} / responseFormat=${profile.responseFormat} / replay=${profile.source}`;
}
