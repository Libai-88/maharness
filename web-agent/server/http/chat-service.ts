/**
 * server/http/chat-service.ts —— 对话能力层的宿主端口与热刷新
 *
 * server 不直接 import core/chat：这里只暴露路由真正需要的窄端口。
 * - ChatRuntimePort：请求路径上的 providers / prompt / context / approvals / compact / annotate；
 * - ChatAdminPort：启动与热刷新用的 setProviders / setPersonas。
 * 对话插件的策略常量、任务路由与检查点校验留在插件内部，不再穿过宿主边界。
 */
import type { Kernel } from '../../kernel';
import type { CacheProfilePreviewInfo } from '../../contracts/api';
import type { LLMMessage, ModelCapability, ProviderDef, ToolDef } from '../../kernel/types';
import { inferCapabilities } from '../../kernel/modelCatalog';
import type { AgentLoop } from '../../kernel/types';
import { makeRunner } from '../../kernel/types';
import type { ProviderConfig, CompactOptions, CompactResult } from '../host/adapters/chat';
import type { ProviderRow, Store } from '../db';
import type { PersonaChatSource } from '../store/ports';
import { applyToolCheck, toolCheckView } from '../model-tool-check';

/** 刷新对话 Provider 所需的最小读取面（端口化后由 ProviderStore 结构性满足） */
export type ProviderChatSource = Pick<Store, 'listProviders' | 'listModels' | 'getProvider' | 'runs'>;

/** 只透传 run 目标与首轮工具名，不让 server 依赖 core/chat 的内部类型。 */
type PersonaActivationContext = { objective?: string; activeTools?: readonly string[] };

interface PendingApproval {
  id: string;
  name: string;
  summary: string;
  args?: unknown;
  sessionId?: string;
  runId?: string;
  parentRunId?: string;
  approvalSource?: 'subagent' | 'parallel';
  createdAt: number;
  expiresAt: number;
}

export interface RuntimePendingCard {
  id: string;
  kind: 'question' | 'secret';
  status: 'pending';
  title: string;
  body?: string;
  payload: Record<string, unknown>;
  sessionId?: string;
  runId?: string;
  codingSessionId?: string;
  tenantId: string;
  createdAt: number;
  expiresAt: number;
}

interface RuntimeCardResponse {
  ok: boolean;
  duplicate?: boolean;
  status?: string;
  result?: Record<string, unknown>;
  code?: string;
  error?: string;
}

/**
 * 对话运行时端口：路由真正需要的读取/执行面。
 *
 * `getPrompt` 只暴露对话插件当前使用的基础运行时提示词；人设与规则通过
 * `getUserContext` 以独立上下文消息注入，路由不再知道两个 prompt 的存在。
 */
export interface ChatRuntimePort {
  readonly providers: ProviderDef[];
  getPrompt: () => string;
  getUserContext?: (activation?: PersonaActivationContext, partition?: 'all' | 'stable' | 'activated') => LLMMessage[];
  listApprovals: (sessionId?: string) => PendingApproval[];
  compactHistory: (history: LLMMessage[], maxTokens: number, opts?: CompactOptions) => Promise<CompactResult>;
  annotateToolDef: (t: ToolDef) => ToolDef;
}

/** 通用交互卡片端口：独立于 ChatRuntimePort，避免继续膨胀对话主端口。 */
export interface CardRuntimePort {
  listCards?: (filter?: { tenantId?: string; sessionId?: string; codingSessionId?: string }) => RuntimePendingCard[];
  getPendingCard?: (id: string) => RuntimePendingCard | undefined;
  createSecretCard?: (input: {
    title: string;
    description?: string;
    secretRef: string;
    owner: { tenantId: string; sessionId?: string; runId?: string; codingSessionId?: string };
  }) => RuntimePendingCard | { error: string };
  respondQuestionCard?: (
    id: string,
    answer: { optionId?: string; text?: string },
    opts?: { idempotencyKey?: string; tenantId?: string },
  ) => RuntimeCardResponse;
  submitSecretCard?: (
    id: string,
    result: { secretRef: string; masked: string },
    opts?: { idempotencyKey?: string; tenantId?: string },
  ) => RuntimeCardResponse;
  cancelCard?: (id: string, opts?: { tenantId?: string; reason?: string; idempotencyKey?: string }) => RuntimeCardResponse;
}

/** 对话管理端口：只用于启动/热刷新，不进入请求路径。 */
export interface ChatAdminPort {
  setProviders: (cfgs: ProviderConfig[]) => void;
  setPersonas: (list: { name: string; content: string }[]) => void;
}

/** 缓存管理端口：降级记忆观测/清除与模型缓存画像预览。 */
interface CacheHintView {
  routeKey: string;
  providerId: string;
  model: string;
  hints: string[];
  expiresAt: number;
  expiresInMs: number;
}

interface CachePreviewInput {
  providerId: string;
  protocol?: string;
  model: string;
  baseCap?: Partial<ModelCapability>;
  override?: import('../../kernel/plugin-api').CacheCapabilityOverride;
  disabledHints?: string[];
}

interface CacheAdminPort {
  listHints: () => CacheHintView[];
  clearHints: (providerId?: string, model?: string) => CacheHintView[];
  previewProfile: (input: CachePreviewInput) => CacheProfilePreviewInfo;
}

interface ChatBackend extends ChatAdminPort, CacheAdminPort, CardRuntimePort {
  providers: ProviderDef[];
  getRuntimePrompt: () => string;
  getUserContext?: (activation?: PersonaActivationContext, partition?: 'all' | 'stable' | 'activated') => LLMMessage[];
  listApprovals: (sessionId?: string) => PendingApproval[];
  compactHistory: (history: LLMMessage[], maxTokens: number, opts?: CompactOptions) => Promise<CompactResult>;
  annotateToolDef: (t: ToolDef) => ToolDef;
}

function resolveChatBackend(kernel: Kernel): ChatBackend | undefined {
  return kernel.plugins.resolveService('service:chat') as ChatBackend | undefined;
}

export function getChatRuntime(kernel: Kernel): ChatRuntimePort | undefined {
  const chat = resolveChatBackend(kernel);
  if (!chat) return undefined;
  const readUserContext = chat.getUserContext;
  return {
    get providers() {
      return chat.providers;
    },
    getPrompt: () => chat.getRuntimePrompt(),
    getUserContext: readUserContext ? (activation, partition) => readUserContext.call(chat, activation, partition) : undefined,
    listApprovals: (sessionId) => chat.listApprovals(sessionId),
    compactHistory: (history, maxTokens, opts) => chat.compactHistory(history, maxTokens, opts),
    annotateToolDef: (tool) => chat.annotateToolDef(tool),
  };
}

export function getCardRuntime(kernel: Kernel): CardRuntimePort | undefined {
  const chat = resolveChatBackend(kernel);
  if (!chat) return undefined;
  return {
    ...(chat.listCards ? { listCards: (filter) => chat.listCards?.(filter) ?? [] } : {}),
    ...(chat.getPendingCard ? { getPendingCard: (id) => chat.getPendingCard?.(id) } : {}),
    ...(chat.createSecretCard ? { createSecretCard: (input) => chat.createSecretCard?.(input) ?? { error: '卡片服务未就绪' } } : {}),
    ...(chat.respondQuestionCard
      ? { respondQuestionCard: (id, answer, opts) => chat.respondQuestionCard?.(id, answer, opts) ?? { ok: false } }
      : {}),
    ...(chat.submitSecretCard
      ? { submitSecretCard: (id, result, opts) => chat.submitSecretCard?.(id, result, opts) ?? { ok: false } }
      : {}),
    ...(chat.cancelCard ? { cancelCard: (id, opts) => chat.cancelCard?.(id, opts) ?? { ok: false } } : {}),
  };
}

export function getChatAdmin(kernel: Kernel): ChatAdminPort | undefined {
  const chat = resolveChatBackend(kernel);
  if (!chat) return undefined;
  return {
    setProviders: (cfgs) => chat.setProviders(cfgs),
    setPersonas: (list) => chat.setPersonas(list),
  };
}

export function getCacheAdmin(kernel: Kernel): CacheAdminPort | undefined {
  const chat = resolveChatBackend(kernel);
  if (!chat) return undefined;
  if (typeof chat.listHints !== 'function' || typeof chat.clearHints !== 'function' || typeof chat.previewProfile !== 'function') {
    return undefined;
  }
  return {
    listHints: () => chat.listHints(),
    clearHints: (providerId, model) => chat.clearHints(providerId, model),
    previewProfile: (input) => chat.previewProfile(input),
  };
}

/**
 * 造一个执行循环（service:runner）：server 层不再从 chat 服务里掏 runner——
 * 循环是可被任意插件接管的独立服务，对话引擎只是它的【默认实现】提供者。
 * 返回 undefined 表示无插件提供循环（如对话引擎被停用）：调用方据此返回可读错误。
 */
export function getRunner(kernel: Kernel): AgentLoop | undefined {
  return makeRunner(kernel as unknown as Parameters<typeof makeRunner>[0]);
}

/** 用 DB 中的启用 Provider 刷新对话服务（热生效，无需重启）；一并带上协议与模型能力 */
export function refreshChatProviders(kernel: Kernel, store: ProviderChatSource): void {
  const chat = getChatAdmin(kernel);
  if (!chat) return;
  const rows = store.listProviders().filter((r) => r.enabled);
  const allModels = store.listModels();
  chat.setProviders(
    rows.map((r) => ({
      id: r.id,
      baseUrl: r.baseUrl,
      apiKey: r.apiKey,
      model: r.model,
      protocol: r.protocol ?? 'openai',
      models: capabilitiesOf(
        r,
        r.model,
        allModels.filter((m) => m.providerId === r.id),
        store,
      ),
      inputPrice: r.priceIn ?? undefined,
      outputPrice: r.priceOut ?? undefined,
    })),
  );
}

/**
 * DB 模型行 → 运行时能力表；默认模型未登记时按目录推断补一条，保证路由永不缺数据。
 * 工具能力以真实探测为准：`not_confirmed` 会关闭工具面，`confirmed` 会开启；
 * 用户手工配置（source=manual）优先，不被探测覆盖。
 */
function capabilitiesOf(
  provider: ProviderRow,
  defaultModel: string,
  rows: ReturnType<Store['listModels']>,
  store: ProviderChatSource,
): ModelCapability[] {
  const toolsFor = (modelId: string, inferred: boolean, source?: string) =>
    applyToolCheck(source, inferred, toolCheckView(store, provider, modelId).status);
  const out: ModelCapability[] = rows.map((m) => {
    const inferred = inferCapabilities(m.modelId, provider.id);
    return {
      modelId: m.modelId,
      contextWindow: m.contextWindow ?? inferred.contextWindow,
      maxOutput: m.maxOutput ?? inferred.maxOutput,
      vision: !!m.vision,
      tools: toolsFor(m.modelId, !!m.tools, m.source),
      reasoning: !!m.reasoning,
      priceIn: m.priceIn ?? inferred.priceIn,
      priceOut: m.priceOut ?? inferred.priceOut,
      enabled: !!m.enabled,
      source: m.source,
      latencyMs: m.latencyMs ?? undefined,
      privacyTier: m.privacyTier ?? undefined,
      riskLevel: m.riskLevel ?? undefined,
      ...(m.cacheProfile ?? {}),
      compatProfile: m.compatProfile ?? undefined,
    };
  });
  if (defaultModel && !out.some((m) => m.modelId === defaultModel)) {
    const inferred = inferCapabilities(defaultModel, provider.id);
    out.push({
      modelId: defaultModel,
      ...inferred,
      tools: toolsFor(defaultModel, inferred.tools, 'inferred'),
      enabled: true,
      source: 'inferred',
    });
  }
  return out;
}

/** 用 DB 中的启用人设刷新对话服务（L1 层，热生效） */
export function refreshChatPersonas(kernel: Kernel, store: PersonaChatSource): void {
  const chat = getChatAdmin(kernel);
  if (!chat) return;
  const rows = store.listPersonas().filter((r) => r.enabled);
  chat.setPersonas(rows.map((r) => ({ name: r.name, content: r.content })));
}
