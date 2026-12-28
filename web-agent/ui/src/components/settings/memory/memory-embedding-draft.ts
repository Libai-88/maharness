// ui/src/components/settings/memory/memory-embedding-draft.ts —— 本地 Embedding 设置草稿、校验与状态标签。
import type { MemoryEmbeddingViewWire } from '@/generated/contracts';
import type { MemoryEmbeddingPatchInput } from '@/memory-governance-api';

export interface EmbeddingDraft {
  enabled: boolean;
  baseUrl: string;
  model: string;
  apiKeyEnv: string;
  apiKey: string;
  timeoutMs: string;
  dimensions: string;
  batchSize: string;
  maxTokensPerMonth: string;
  maxCostPerMonthUsd: string;
  pricePerMillionTokens: string;
}

export type ConfigSlice = Pick<
  MemoryEmbeddingViewWire,
  | 'enabled'
  | 'baseUrl'
  | 'model'
  | 'apiKeyEnv'
  | 'apiKeyRef'
  | 'apiKeySource'
  | 'timeoutMs'
  | 'dimensions'
  | 'batchSize'
  | 'maxTokensPerMonth'
  | 'maxCostPerMonthUsd'
  | 'pricePerMillionTokens'
>;

export const EMBEDDING_KEY_SOURCE_LABELS: Record<MemoryEmbeddingViewWire['apiKeySource'], string> = {
  vault: '本机加密保管库',
  env: '环境变量',
  none: '未配置',
};

export const EMBEDDING_STATUS_LABELS: Record<MemoryEmbeddingViewWire['status'], string> = {
  disabled: '未启用',
  unconfigured: '待配置',
  ok: '正常',
  near_limit: '接近预算',
  exceeded: '超预算',
};

export const EMBEDDING_SOURCE_LABELS: Record<MemoryEmbeddingViewWire['source'], string> = {
  settings: '本页设置',
  service: '宿主注入服务',
  none: '未配置',
};

export const EMBEDDING_STATUS_VARIANTS: Record<MemoryEmbeddingViewWire['status'], 'default' | 'secondary' | 'destructive' | 'outline'> = {
  disabled: 'secondary',
  unconfigured: 'outline',
  ok: 'default',
  near_limit: 'outline',
  exceeded: 'destructive',
};

const ENV_NAME = /^[A-Z][A-Z0-9_]{0,63}$/;

export function embeddingSliceOf(view: ConfigSlice): ConfigSlice {
  return {
    enabled: view.enabled,
    baseUrl: view.baseUrl,
    model: view.model,
    apiKeyEnv: view.apiKeyEnv,
    apiKeyRef: view.apiKeyRef,
    apiKeySource: view.apiKeySource,
    timeoutMs: view.timeoutMs,
    dimensions: view.dimensions,
    batchSize: view.batchSize,
    maxTokensPerMonth: view.maxTokensPerMonth,
    maxCostPerMonthUsd: view.maxCostPerMonthUsd,
    pricePerMillionTokens: view.pricePerMillionTokens,
  };
}

export function embeddingDraftOf(config: ConfigSlice): EmbeddingDraft {
  return {
    enabled: config.enabled,
    baseUrl: config.baseUrl,
    model: config.model,
    apiKeyEnv: config.apiKeyEnv,
    apiKey: '',
    timeoutMs: String(config.timeoutMs),
    dimensions: String(config.dimensions),
    batchSize: String(config.batchSize),
    maxTokensPerMonth: String(config.maxTokensPerMonth),
    maxCostPerMonthUsd: String(config.maxCostPerMonthUsd),
    pricePerMillionTokens: String(config.pricePerMillionTokens),
  };
}

function parseInteger(raw: string, label: string, min: number, max: number): number | string {
  const value = Number(raw);
  if (raw.trim() === '' || !Number.isInteger(value) || value < min || value > max) return `${label}需为 ${min} 到 ${max} 的整数`;
  return value;
}

function parseDecimal(raw: string, label: string, min: number, max: number): number | string {
  const value = Number(raw);
  if (raw.trim() === '' || !Number.isFinite(value) || value < min || value > max) return `${label}需在 ${min} 到 ${max} 之间`;
  return value;
}

function validateBaseUrl(raw: string): string | null {
  if (!raw) return null;
  if (raw.length > 500) return 'Embedding 服务地址过长';
  try {
    const url = new URL(raw);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return 'Embedding 服务地址只支持 http 或 https';
    if (url.username || url.password) return 'Embedding 服务地址不能内嵌账号密码，密钥请存入本机加密保管库或环境变量';
  } catch {
    return 'Embedding 服务地址必须是合法的 http(s) URL';
  }
  return null;
}

function parseTextFields(draft: EmbeddingDraft): { baseUrl: string; model: string; apiKeyEnv: string; apiKey: string } | string {
  const baseUrl = draft.baseUrl.trim().replace(/\/+$/, '');
  const urlProblem = validateBaseUrl(baseUrl);
  if (urlProblem) return urlProblem;
  const model = draft.model.trim();
  if (model.length > 120) return 'Embedding 模型名不能超过 120 字';
  const apiKeyEnv = draft.apiKeyEnv.trim();
  if (apiKeyEnv && !ENV_NAME.test(apiKeyEnv)) return 'API Key 环境变量名需为大写字母、数字、下划线且以字母开头';
  const apiKey = draft.apiKey.trim();
  if (apiKey.length > 4096) return 'API Key 不能超过 4096 字';
  if (draft.enabled && (!baseUrl || !model)) return '启用前需要填写 Embedding 服务地址与模型名';
  return { baseUrl, model, apiKeyEnv, apiKey };
}

interface NumericFields {
  timeoutMs: number;
  dimensions: number;
  batchSize: number;
  maxTokensPerMonth: number;
  maxCostPerMonthUsd: number;
  pricePerMillionTokens: number;
}

function parseNumericFields(draft: EmbeddingDraft): NumericFields | string {
  const timeoutMs = parseInteger(draft.timeoutMs, '超时时间（毫秒）', 1000, 120000);
  if (typeof timeoutMs === 'string') return timeoutMs;
  const dimensions = parseInteger(draft.dimensions, '向量维度', 0, 16384);
  if (typeof dimensions === 'string') return dimensions;
  const batchSize = parseInteger(draft.batchSize, '批大小', 1, 16);
  if (typeof batchSize === 'string') return batchSize;
  const maxTokensPerMonth = parseInteger(draft.maxTokensPerMonth, '月度 token 预算', 0, 1_000_000_000);
  if (typeof maxTokensPerMonth === 'string') return maxTokensPerMonth;
  const maxCostPerMonthUsd = parseDecimal(draft.maxCostPerMonthUsd, '月度成本预算', 0, 1_000_000);
  if (typeof maxCostPerMonthUsd === 'string') return maxCostPerMonthUsd;
  const pricePerMillionTokens = parseDecimal(draft.pricePerMillionTokens, '每百万 token 单价', 0, 100_000);
  if (typeof pricePerMillionTokens === 'string') return pricePerMillionTokens;
  return { timeoutMs, dimensions, batchSize, maxTokensPerMonth, maxCostPerMonthUsd, pricePerMillionTokens };
}

export function embeddingPatchOfDraft(draft: EmbeddingDraft): MemoryEmbeddingPatchInput | string {
  const text = parseTextFields(draft);
  if (typeof text === 'string') return text;
  const numbers = parseNumericFields(draft);
  if (typeof numbers === 'string') return numbers;
  const { apiKey, ...rest } = text;
  return {
    enabled: draft.enabled,
    ...rest,
    ...(apiKey ? { apiKey } : {}),
    ...numbers,
  };
}
