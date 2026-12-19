/**
 * core/chat/cache/diagnostics.ts —— 缓存画像预览（设置页高级区与诊断接口共用）。
 * 纯函数：不写账本、不发请求，只按当前策略与候选覆盖字段算出最终生效画像和请求计划。
 */
import { buildCachePlan, readCachePolicyConfig, type CachePolicyConfig } from './policy';
import { resolveCacheProfile } from './profiles';
import type { CacheProfile } from './types';
import type { CacheCapabilityOverride, ChatCachePlan, ModelCapability } from '../../../kernel/plugin-api';

export interface CacheProfilePreviewInput {
  providerId: string;
  protocol?: string;
  model: string;
  /** 候选模型覆盖字段（编辑中尚未保存的值） */
  override?: CacheCapabilityOverride;
  /** 当前模型的其他能力/价格（让预览里的定价与缓存政策更接近真实生效值） */
  baseCap?: Partial<ModelCapability>;
  /** 额外禁用提示（如本进程记得的 400 降级） */
  disabledHints?: string[];
  policy?: CachePolicyConfig;
  estimatedRequestTokens?: number;
}

export interface CacheProfilePreview {
  profile: CacheProfile;
  plan: ChatCachePlan;
}

function previewCap(
  model: string,
  baseCap: Partial<ModelCapability> | undefined,
  override: CacheCapabilityOverride | undefined,
): ModelCapability {
  return {
    modelId: model,
    contextWindow: 0,
    maxOutput: 0,
    vision: false,
    tools: false,
    reasoning: false,
    priceIn: 0,
    priceOut: 0,
    enabled: true,
    source: 'preview',
    ...baseCap,
    ...override,
  };
}

export function previewCacheProfile(input: CacheProfilePreviewInput): CacheProfilePreview {
  const cap = input.override || input.baseCap ? previewCap(input.model, input.baseCap, input.override) : undefined;
  const profile = resolveCacheProfile({
    providerId: input.providerId,
    protocol: input.protocol,
    model: input.model,
    cap,
    disabledHints: input.disabledHints,
  });
  const estimated = input.estimatedRequestTokens ?? Math.max(4000, profile.minPrefixTokens);
  const { plan } = buildCachePlan({
    providerId: input.providerId,
    protocol: input.protocol,
    model: input.model,
    cap,
    sessionKey: 'preview',
    fingerprint: 'preview',
    estimatedRequestTokens: estimated,
    policy: input.policy ?? {},
    disabledHints: input.disabledHints,
  });
  return { profile, plan };
}

/** 对话插件启动时绑定 kernel.config 的配置读取器，生成预览时自动带入当前 cache.l3 策略。 */
export function previewWithConfig(
  get: (key: string, fallback?: unknown) => unknown,
  input: Omit<CacheProfilePreviewInput, 'policy'>,
): CacheProfilePreview {
  return previewCacheProfile({ ...input, policy: readCachePolicyConfig(get) });
}
