/** server/usecases/provider-models.ts —— 模型列表拉取与模型画像（ADR 0010） */
import type { ModelCapability } from '../../kernel/types';
import type { CacheCapabilityOverride } from '../../kernel/plugin-api';
import { resolveCompatProfile as resolveCompat, validateCompatProfile, type CompatProfileOverride } from '../../contracts/compat-profile';
import { MODEL_SCHEMA_VERSION, stableModelIdentity } from '../../kernel/model-schema';
import type { ProviderStore } from '../store/ports';
import { assertProviderBaseUrl } from '../http/security';
import { getCacheAdmin, refreshChatProviders } from '../http/chat-service';
import { UsecaseError } from './error';
import { validateCacheProfile } from './model-cache-profile';
import { capabilitiesOfPulled, fetchProviderModels, isConcurrentStoreWrite, PROTOCOLS } from './provider-support';
import { priceOf } from './provider-price';
import type { ProviderDeps } from './providers';
import type { ProviderProtocol, PulledModel } from './provider-support';

type ModelListRow = ReturnType<ProviderStore['listModels']>[number];
type ProviderRow = NonNullable<ReturnType<ProviderStore['getProvider']>>;

function baseCapOf(row: ModelListRow): Partial<ModelCapability> {
  return {
    modelId: row.modelId,
    contextWindow: row.contextWindow ?? 0,
    maxOutput: row.maxOutput ?? 0,
    vision: !!row.vision,
    tools: !!row.tools,
    reasoning: !!row.reasoning,
    priceIn: row.priceIn ?? 0,
    priceOut: row.priceOut ?? 0,
    enabled: !!row.enabled,
    source: row.source,
    latencyMs: row.latencyMs ?? undefined,
    privacyTier: row.privacyTier ?? undefined,
    riskLevel: row.riskLevel ?? undefined,
    compatProfile: row.compatProfile ?? undefined,
  };
}

function previewForModel(
  deps: ProviderDeps,
  provider: ProviderRow,
  row: ModelListRow,
  override: CacheCapabilityOverride | null,
): import('../../contracts/api').CacheProfilePreviewInfo | undefined {
  const admin = getCacheAdmin(deps.kernel);
  if (!admin) return undefined;
  return admin.previewProfile({
    providerId: provider.id,
    protocol: provider.protocol ?? 'openai',
    model: row.modelId,
    baseCap: baseCapOf(row),
    override: override ?? undefined,
  });
}

/** 模型画像数值字段：null/空白表示清空；其余必须是非负安全整数。 */
function integerOf(value: unknown, label: string): number | null {
  if (value === null || (typeof value === 'string' && !value.trim())) return null;
  if (typeof value !== 'number' && typeof value !== 'string') throw new UsecaseError(400, `${label}必须是非负整数`);
  const number = Number(value);
  if (!Number.isSafeInteger(number) || number < 0) throw new UsecaseError(400, `${label}必须是非负整数`);
  return number;
}

function resolvePullTarget(store: ProviderStore, body: Record<string, unknown>) {
  const baseUrl = typeof body.baseUrl === 'string' ? body.baseUrl : undefined;
  const providerId = typeof body.providerId === 'string' ? body.providerId : undefined;
  const existingRow = providerId ? store.getProvider(String(providerId)) : undefined;
  const rawProtocol = String(body.protocol ?? '').trim();
  const protocol = rawProtocol || (existingRow?.protocol ?? 'openai');
  const apiKey = typeof body.apiKey === 'string' ? body.apiKey : undefined;
  const useKey = apiKey || (existingRow?.apiKey ?? '');
  if (!PROTOCOLS.includes(protocol as ProviderProtocol)) throw new UsecaseError(400, `protocol 非法: ${protocol}`);
  if (!baseUrl?.trim()) throw new UsecaseError(400, '地址为必填');
  if (!useKey.trim() && protocol !== 'ollama') throw new UsecaseError(400, '地址 / Key 均为必填（编辑已保存供应商时 Key 可留空）');
  return { base: baseUrl.trim().replace(/\/+$/, ''), protocol, useKey, existingRow };
}

async function fetchValidatedModels(base: string, protocol: string, useKey: string): Promise<PulledModel[]> {
  try {
    await assertProviderBaseUrl(base);
  } catch (err) {
    throw new UsecaseError(400, err instanceof Error ? err.message : String(err));
  }
  let raw: PulledModel[];
  try {
    raw = await fetchProviderModels(base, protocol as ProviderProtocol, useKey);
  } catch (err) {
    throw new UsecaseError(400, err instanceof Error ? err.message : String(err));
  }
  if (!raw.length) throw new UsecaseError(400, '响应中没有模型列表（data 为空或非该协议格式）');
  return raw;
}

function persistPulledModels(deps: ProviderDeps, providerId: string, out: ReturnType<typeof capabilitiesOfPulled>[]): void {
  deps.store.upsertModels(
    out.map((o) => ({
      providerId,
      modelId: o.id,
      contextWindow: o.contextWindow,
      maxOutput: o.maxOutput,
      vision: o.vision ? 1 : 0,
      tools: o.tools ? 1 : 0,
      reasoning: o.reasoning ? 1 : 0,
      priceIn: o.priceIn,
      priceOut: o.priceOut,
      source: o.source,
      enabled: 1,
    })),
  );
  refreshChatProviders(deps.kernel, deps.store);
}

/** 拉取模型列表（openai / anthropic / ollama 三协议），并落 models 表。
 *  persist=false 时只返回不落库（新增供应商尚未保存的场景）。 */
export async function pullModels(deps: ProviderDeps, body: Record<string, unknown>) {
  const target = resolvePullTarget(deps.store, body);
  const raw = await fetchValidatedModels(target.base, target.protocol, target.useKey);
  const pid = target.existingRow?.id ?? String(body.providerDraftId ?? 'draft');
  const out = raw.map((m) => ({
    label: m.label,
    ...capabilitiesOfPulled(pid, m.id, m.raw),
  }));
  if (body.persist !== false && target.existingRow) persistPulledModels(deps, target.existingRow.id, out);
  return { ok: true, protocol: target.protocol, count: out.length, models: out.slice(0, 500) };
}

export function readModels(store: ProviderStore, providerId: string) {
  if (!store.getProvider(providerId)) throw new UsecaseError(404, '供应商不存在');
  return {
    schemaVersion: MODEL_SCHEMA_VERSION,
    models: store.listModels(providerId).map((m) => ({ ...m, ...stableModelIdentity(m.providerId, m.modelId) })),
  };
}

function resolveCacheProfile(prev: ModelListRow, body: Record<string, unknown>): CacheCapabilityOverride | null {
  if (body.cacheProfile === undefined) return prev.cacheProfile ?? null;
  const checked = validateCacheProfile(body.cacheProfile);
  if (!checked.ok) throw new UsecaseError(400, checked.error);
  return checked.value;
}

function resolveModelCompatProfile(prev: ModelListRow, body: Record<string, unknown>): CompatProfileOverride | null {
  if (body.compatProfile === undefined) return prev.compatProfile ?? null;
  const checked = validateCompatProfile(body.compatProfile);
  if (!checked.ok) throw new UsecaseError(400, checked.error);
  return checked.value;
}

function oneOf<T extends string>(value: unknown, allowed: readonly T[]): T | null {
  const text = String(value);
  return allowed.includes(text as T) ? (text as T) : null;
}

function modelCoreFields(prev: ModelListRow, body: Record<string, unknown>) {
  return {
    contextWindow: body.contextWindow === undefined ? prev.contextWindow : integerOf(body.contextWindow, '上下文窗口'),
    maxOutput: body.maxOutput === undefined ? prev.maxOutput : integerOf(body.maxOutput, '最大输出'),
    vision: body.vision === undefined ? prev.vision : Number(body.vision ? 1 : 0),
    tools: body.tools === undefined ? prev.tools : Number(body.tools ? 1 : 0),
    reasoning: body.reasoning === undefined ? prev.reasoning : Number(body.reasoning ? 1 : 0),
    enabled: body.enabled === undefined ? prev.enabled : Number(body.enabled ? 1 : 0),
  };
}

function modelPriceTierFields(prev: ModelListRow, body: Record<string, unknown>) {
  return {
    priceIn: body.priceIn === undefined ? (prev.priceIn ?? null) : (priceOf(body.priceIn, '输入价格') ?? null),
    priceOut: body.priceOut === undefined ? (prev.priceOut ?? null) : (priceOf(body.priceOut, '输出价格') ?? null),
    latencyMs: body.latencyMs === undefined ? prev.latencyMs : integerOf(body.latencyMs, '延迟'),
    privacyTier: body.privacyTier === undefined ? prev.privacyTier : oneOf(body.privacyTier, ['local', 'trusted', 'external'] as const),
    riskLevel: body.riskLevel === undefined ? prev.riskLevel : oneOf(body.riskLevel, ['low', 'medium', 'high'] as const),
  };
}

function applyModelBody(
  prev: ModelListRow,
  body: Record<string, unknown>,
  cacheProfile: CacheCapabilityOverride | null,
  compatProfile: CompatProfileOverride | null,
): ModelListRow {
  return {
    ...prev,
    ...modelCoreFields(prev, body),
    ...modelPriceTierFields(prev, body),
    source: 'manual',
    cacheProfile,
    compatProfile,
  };
}

/** 手改单个模型的能力位/价格（modelId 走 query：模型名含 / : 等字符，不能进路径） */
export function updateModelProfile(deps: ProviderDeps, providerId: string, query: Record<string, unknown>, body: Record<string, unknown>) {
  const { kernel, store } = deps;
  const provider = store.getProvider(providerId);
  if (!provider) throw new UsecaseError(404, '供应商不存在');
  const modelId = String(query.model ?? body.modelId ?? '');
  const prev = store.listModels(provider.id).find((m) => m.modelId === modelId);
  if (!prev) throw new UsecaseError(404, '模型未登记，请先拉取模型列表');
  if (!Number.isSafeInteger(body.expectedUpdatedAt)) throw new UsecaseError(428, '更新模型画像前须携带读取到的 updatedAt 版本');
  const cacheProfile = resolveCacheProfile(prev, body);
  const compatProfile = resolveModelCompatProfile(prev, body);
  const nextRow = applyModelBody(prev, body, cacheProfile, compatProfile);
  try {
    store.updateModel(nextRow, Number(body.expectedUpdatedAt));
  } catch (error) {
    if (isConcurrentStoreWrite(error)) throw new UsecaseError(409, '模型画像已被其他写入者修改，请重新读取后再保存');
    throw error;
  }
  refreshChatProviders(kernel, store);
  const effectiveProfile = previewForModel(deps, provider, nextRow, cacheProfile);
  const effectiveCompatProfile = resolveCompat(provider.protocol ?? 'openai', provider.id, nextRow.modelId, compatProfile);
  return { ok: true, cacheProfile, compatProfile, effectiveCompatProfile, ...(effectiveProfile ? { effectiveProfile } : {}) };
}

/** 预览候选缓存覆盖字段的最终生效画像（不落库，便于设置页编辑时即时校验与查看） */
export function previewModelCacheProfile(
  deps: ProviderDeps,
  providerId: string,
  query: Record<string, unknown>,
  body: Record<string, unknown>,
) {
  const provider = deps.store.getProvider(providerId);
  if (!provider) throw new UsecaseError(404, '供应商不存在');
  const modelId = String(query.model ?? body.modelId ?? '');
  const row = deps.store.listModels(provider.id).find((m) => m.modelId === modelId);
  if (!row) throw new UsecaseError(404, '模型未登记，请先拉取模型列表');
  const cacheProfile = resolveCacheProfile(row, body);
  const compatProfile = resolveModelCompatProfile(row, body);
  const effectiveProfile = previewForModel(deps, provider, row, cacheProfile);
  const effectiveCompatProfile = resolveCompat(provider.protocol ?? 'openai', provider.id, modelId, compatProfile);
  if (!effectiveProfile) throw new UsecaseError(503, '对话引擎未加载，无法预览缓存画像');
  return { ok: true, cacheProfile, compatProfile, effectiveCompatProfile, effectiveProfile };
}
