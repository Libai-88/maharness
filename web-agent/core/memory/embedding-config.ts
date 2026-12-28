import { MemoryRuntimeError } from './errors';
import type { MemoryEmbeddingConfig, MemoryEmbeddingUsage } from './embedding-types';

export const EMBEDDING_DEFAULTS: MemoryEmbeddingConfig = {
  enabled: false,
  baseUrl: '',
  model: '',
  apiKeyEnv: 'EMBEDDING_API_KEY',
  apiKeyRef: '',
  timeoutMs: 30_000,
  dimensions: 0,
  batchSize: 4,
  maxTokensPerMonth: 1_000_000,
  maxCostPerMonthUsd: 0,
  pricePerMillionTokens: 0,
};

const ENV_NAME = /^[A-Z][A-Z0-9_]{0,63}$/;
export const EMBEDDING_KEY_REF = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
export const DEFAULT_EMBEDDING_KEY_REF = 'memory.embedding.apiKey';

function fail(code: string, message: string): never {
  throw new MemoryRuntimeError(400, code, message);
}

function boundedNumber(value: unknown, current: number, min: number, max: number, code: string, label: string): number {
  if (value === undefined) return current;
  const n = Number(value);
  if (!Number.isFinite(n) || n < min || n > max) fail(code, `${label}需在 ${min} 到 ${max} 之间`);
  return n;
}

function cleanBaseUrl(raw: unknown, current: string): string {
  if (raw === undefined) return current;
  if (typeof raw !== 'string') fail('MEMORY_EMBEDDING_INVALID', 'Embedding 服务地址必须是字符串');
  const value = raw.trim().replace(/\/+$/, '');
  if (!value) return '';
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    fail('MEMORY_EMBEDDING_INVALID', 'Embedding 服务地址必须是合法的 http(s) URL');
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    fail('MEMORY_EMBEDDING_INVALID', 'Embedding 服务地址只支持 http 或 https');
  }
  if (url.username || url.password)
    fail('MEMORY_EMBEDDING_INVALID', 'Embedding 服务地址不能内嵌账号密码，密钥请存入本机加密保管库或环境变量');
  if (value.length > 500) fail('MEMORY_EMBEDDING_INVALID', 'Embedding 服务地址过长');
  return value;
}

function cleanModel(raw: unknown, current: string): string {
  if (raw === undefined) return current;
  if (typeof raw !== 'string') fail('MEMORY_EMBEDDING_INVALID', 'Embedding 模型名必须是字符串');
  const value = raw.trim();
  if (value.length > 120) fail('MEMORY_EMBEDDING_INVALID', 'Embedding 模型名不能超过 120 字');
  return value;
}

function cleanApiKeyEnv(raw: unknown, current: string): string {
  if (raw === undefined) return current;
  if (typeof raw !== 'string') fail('MEMORY_EMBEDDING_INVALID', 'API Key 环境变量名必须是字符串');
  const value = raw.trim();
  if (!value) return '';
  if (!ENV_NAME.test(value)) fail('MEMORY_EMBEDDING_INVALID', 'API Key 环境变量名需为大写字母、数字、下划线且以字母开头');
  return value;
}

function cleanApiKeyRef(raw: unknown, current: string): string {
  if (raw === undefined) return current;
  if (typeof raw !== 'string') fail('MEMORY_EMBEDDING_INVALID', '保管库密钥引用必须是字符串');
  const value = raw.trim();
  if (!value) return '';
  if (!EMBEDDING_KEY_REF.test(value))
    fail('MEMORY_EMBEDDING_INVALID', '保管库密钥引用只能包含字母、数字、点、下划线、冒号和连字符（1-128 位）');
  return value;
}

/** 兼容旧数据与磁盘脏数据：逐字段收敛到合法范围，非法值回退默认。 */
export function normalizeEmbeddingConfig(raw: unknown): MemoryEmbeddingConfig {
  const source = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
  const out: MemoryEmbeddingConfig = { ...EMBEDDING_DEFAULTS, enabled: source.enabled === true };
  try {
    out.baseUrl = cleanBaseUrl(source.baseUrl, '');
    out.model = cleanModel(source.model, '');
    out.apiKeyEnv = cleanApiKeyEnv(source.apiKeyEnv, EMBEDDING_DEFAULTS.apiKeyEnv);
    out.apiKeyRef = cleanApiKeyRef(source.apiKeyRef, '');
    out.timeoutMs = boundedNumber(source.timeoutMs, out.timeoutMs, 1_000, 120_000, 'MEMORY_EMBEDDING_INVALID', '超时时间');
    out.dimensions = Math.trunc(boundedNumber(source.dimensions, 0, 0, 16_384, 'MEMORY_EMBEDDING_INVALID', '向量维度'));
    out.batchSize = Math.trunc(boundedNumber(source.batchSize, out.batchSize, 1, 16, 'MEMORY_EMBEDDING_INVALID', '批大小'));
    out.maxTokensPerMonth = Math.trunc(
      boundedNumber(source.maxTokensPerMonth, out.maxTokensPerMonth, 0, 1_000_000_000, 'MEMORY_EMBEDDING_INVALID', '月度 token 预算'),
    );
    out.maxCostPerMonthUsd = boundedNumber(
      source.maxCostPerMonthUsd,
      out.maxCostPerMonthUsd,
      0,
      1_000_000,
      'MEMORY_EMBEDDING_INVALID',
      '月度成本预算',
    );
    out.pricePerMillionTokens = boundedNumber(
      source.pricePerMillionTokens,
      out.pricePerMillionTokens,
      0,
      100_000,
      'MEMORY_EMBEDDING_INVALID',
      '每百万 token 单价',
    );
  } catch {
    return { ...EMBEDDING_DEFAULTS, enabled: source.enabled === true };
  }
  return out;
}

export function parseEmbeddingPatch(current: MemoryEmbeddingConfig, raw: unknown): MemoryEmbeddingConfig {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    fail('MEMORY_EMBEDDING_INVALID', 'Embedding 配置格式无效');
  }
  const body = raw as Record<string, unknown>;
  if (body.enabled !== undefined && typeof body.enabled !== 'boolean') {
    fail('MEMORY_EMBEDDING_INVALID', '启用开关必须是布尔值');
  }
  const next: MemoryEmbeddingConfig = {
    enabled: body.enabled === undefined ? current.enabled : body.enabled,
    baseUrl: cleanBaseUrl(body.baseUrl, current.baseUrl),
    model: cleanModel(body.model, current.model),
    apiKeyEnv: cleanApiKeyEnv(body.apiKeyEnv, current.apiKeyEnv),
    apiKeyRef: cleanApiKeyRef(body.apiKeyRef, current.apiKeyRef),
    timeoutMs: Math.trunc(boundedNumber(body.timeoutMs, current.timeoutMs, 1_000, 120_000, 'MEMORY_EMBEDDING_INVALID', '超时时间')),
    dimensions: Math.trunc(boundedNumber(body.dimensions, current.dimensions, 0, 16_384, 'MEMORY_EMBEDDING_INVALID', '向量维度')),
    batchSize: Math.trunc(boundedNumber(body.batchSize, current.batchSize, 1, 16, 'MEMORY_EMBEDDING_INVALID', '批大小')),
    maxTokensPerMonth: Math.trunc(
      boundedNumber(body.maxTokensPerMonth, current.maxTokensPerMonth, 0, 1_000_000_000, 'MEMORY_EMBEDDING_INVALID', '月度 token 预算'),
    ),
    maxCostPerMonthUsd: boundedNumber(
      body.maxCostPerMonthUsd,
      current.maxCostPerMonthUsd,
      0,
      1_000_000,
      'MEMORY_EMBEDDING_INVALID',
      '月度成本预算',
    ),
    pricePerMillionTokens: boundedNumber(
      body.pricePerMillionTokens,
      current.pricePerMillionTokens,
      0,
      100_000,
      'MEMORY_EMBEDDING_INVALID',
      '每百万 token 单价',
    ),
  };
  if (next.enabled && (!next.baseUrl || !next.model)) {
    fail('MEMORY_EMBEDDING_INVALID', '启用前需要填写 Embedding 服务地址与模型名');
  }
  return next;
}

export function currentPeriod(now: number): string {
  return new Date(now).toISOString().slice(0, 7);
}

export function emptyUsage(now: number): MemoryEmbeddingUsage {
  return {
    period: currentPeriod(now),
    tokens: 0,
    calls: 0,
    failures: 0,
    budgetDenied: 0,
    estimatedCostUsd: 0,
    updatedAt: now,
  };
}

export function normalizeUsageMap(raw: unknown, now: number): Record<string, MemoryEmbeddingUsage> {
  const source = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
  const out: Record<string, MemoryEmbeddingUsage> = {};
  for (const [tenantId, value] of Object.entries(source)) {
    if (!tenantId || tenantId.length > 64) continue;
    out[tenantId] = normalizeUsage(value, now);
  }
  return out;
}

export function normalizeUsage(raw: unknown, now: number): MemoryEmbeddingUsage {
  const source = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
  const period = typeof source.period === 'string' && /^\d{4}-\d{2}$/.test(source.period) ? source.period : currentPeriod(now);
  const num = (key: string) => (typeof source[key] === 'number' && Number.isFinite(source[key]) ? Math.max(0, source[key] as number) : 0);
  return {
    period,
    tokens: Math.trunc(num('tokens')),
    calls: Math.trunc(num('calls')),
    failures: Math.trunc(num('failures')),
    budgetDenied: Math.trunc(num('budgetDenied')),
    estimatedCostUsd: num('estimatedCostUsd'),
    ...(typeof source.lastError === 'string' && source.lastError ? { lastError: source.lastError.slice(0, 160) } : {}),
    updatedAt: typeof source.updatedAt === 'number' ? source.updatedAt : now,
  };
}
