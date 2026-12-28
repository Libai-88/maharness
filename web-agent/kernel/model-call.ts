import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';
import type { ChatOptions, LLMChunk, LLMMessage, ProviderDef } from './types';
import { countMessageTokens, deterministicInputTokenUpperBound, estimateTokens } from './tokens';
import { ModelResponseError, type FinishReason } from './model-response';
export type ModelPurpose =
  | 'agent'
  | 'compaction'
  | 'vision'
  | 'mcp_sampling'
  | 'embedding'
  | 'connection_check'
  | 'experience_review'
  | 'experience_audit'
  | 'memory_extract';
export interface ModelCallRecord {
  id: string;
  rootId?: string;
  runId?: string;
  parentRunId?: string;
  scope: 'run' | 'maintenance';
  turn?: number;
  purpose: ModelPurpose;
  providerId: string;
  model: string;
  actualModel?: string;
  startedAt: number;
  finishedAt?: number;
  status: 'running' | 'completed' | 'failed' | 'cancelled' | 'unknown';
  inputEstimate: number;
  outputLimit: number;
  input?: number;
  output?: number;
  inputUpperBound?: number;
  inputUpperBoundSource?: 'provider' | 'conservative';
  contextWindow?: number;
  reservedTokens?: number;
  usageStatus: 'reported' | 'estimated' | 'unknown';
  cost?: number;
  reservedCost?: number;
  cachedInput?: number;
  missInput?: number;
  cacheWriteTokens?: number;
  cacheFeedback?: import('./cache-types').CacheFeedback;
  cacheGrossSaved?: number;
  cacheNetSaved?: number;
  cacheWritePremium?: number;
  cacheBaselineCost?: number;
  cachePrefixHash?: string;
  priceSource: 'configured' | 'catalog' | 'unknown';
  priceIn?: number;
  priceOut?: number;
  error?: string;
  errorCode?: string;
  finishReason?: FinishReason;
  rawFinishReason?: string;
}
export interface ModelCallScope {
  turn?: number;
  runId: string;
  rootId?: string;
  parentRunId?: string;
  signal: AbortSignal;
  cachePrefixHash?: string;
  acquire(signal?: AbortSignal): Promise<() => void>;
  start(record: ModelCallRecord): void;
  finish(record: ModelCallRecord): void;
  input?(record: ModelCallRecord, messages: LLMMessage[], tools: ChatOptions['tools'], tokenizer?: ProviderDef['tokenizer']): void;
  /** Admission and reservation happen atomically before a network request. */
  admit?(record: ModelCallRecord): void;
}
const scopes = new AsyncLocalStorage<ModelCallScope>();
function absorbUsageChunk(record: ModelCallRecord, chunk: Extract<LLMChunk, { type: 'usage' }>): void {
  record.cacheFeedback = chunk.cacheFeedback ?? (chunk.cachedInput !== undefined || chunk.cacheWrite !== undefined ? 'reported' : 'absent');
  const validInput = Number.isSafeInteger(chunk.input) && chunk.input >= 0;
  const validOutput = Number.isSafeInteger(chunk.output) && chunk.output >= 0;
  record.input = validInput ? chunk.input : undefined;
  record.output = validOutput ? chunk.output : undefined;
  record.cachedInput =
    validInput &&
    chunk.cachedInput !== undefined &&
    Number.isSafeInteger(chunk.cachedInput) &&
    chunk.cachedInput >= 0 &&
    chunk.cachedInput <= chunk.input
      ? chunk.cachedInput
      : undefined;
  record.missInput =
    validInput &&
    chunk.missInput !== undefined &&
    Number.isSafeInteger(chunk.missInput) &&
    chunk.missInput >= 0 &&
    chunk.missInput <= chunk.input
      ? chunk.missInput
      : undefined;
  record.cacheWriteTokens =
    chunk.cacheWrite !== undefined && Number.isSafeInteger(chunk.cacheWrite) && chunk.cacheWrite >= 0 ? chunk.cacheWrite : undefined;
  record.usageStatus = chunk.incomplete || !validInput || !validOutput ? 'unknown' : chunk.estimated ? 'estimated' : 'reported';
}
function settleModelRecord(
  record: ModelCallRecord,
  usageChunk: Extract<LLMChunk, { type: 'usage' }> | undefined,
  price: { in: number; out: number } | undefined,
  settleUsage: ChatOptions['settleUsage'],
): void {
  const settlement = usageChunk && record.usageStatus !== 'unknown' ? settleUsage?.(usageChunk) : undefined;
  if (settlement) {
    record.cost = settlement.cost;
    record.cacheFeedback = settlement.feedback;
    if (settlement.grossSaved !== undefined) record.cacheGrossSaved = settlement.grossSaved;
    if (settlement.netSaved !== undefined) record.cacheNetSaved = settlement.netSaved;
    if (settlement.writePremium !== undefined) record.cacheWritePremium = settlement.writePremium;
    if (settlement.baselineCost !== undefined) record.cacheBaselineCost = settlement.baselineCost;
  } else if (price && record.input !== undefined && record.output !== undefined && record.usageStatus !== 'unknown') {
    const cost = (record.input * price.in + record.output * price.out) / 1e6;
    if (Number.isFinite(cost)) record.cost = cost;
  }
}
export const withModelScope = <T>(scope: ModelCallScope, work: () => T): T => scopes.run(scope, work);
export const setModelCallTurn = (turn: number): void => {
  const scope = scopes.getStore();
  if (scope) scope.turn = turn;
};
export const currentModelScope = () => scopes.getStore();

export async function* inModelScope<T>(stream: AsyncIterable<T>, scope: ModelCallScope): AsyncGenerator<T> {
  const iterator = stream[Symbol.asyncIterator]();
  try {
    for (;;) {
      const next = await scopes.run(scope, () => iterator.next());
      if (next.done) return;
      yield next.value;
    }
  } finally {
    await scopes.run(scope, async () => {
      await iterator.return?.();
    });
  }
}

export class ModelAdmissionError extends Error {
  readonly code = 'MODEL_BUDGET_UNCERTAIN';
}

export function modelOutputBudget(provider: ProviderDef, model: string, window?: number): { limit: number; source: 'model' | 'default' } {
  const caps = provider.models?.find((item) => item.modelId === model);
  const known = caps && Number.isSafeInteger(caps.maxOutput) && caps.maxOutput > 0;
  const capacity = window ?? caps?.contextWindow;
  const reserve = capacity && Number.isFinite(capacity) && capacity > 0 ? Math.max(1, Math.floor(capacity * 0.15)) : undefined;
  return { limit: known ? Math.min(caps.maxOutput, reserve ?? caps.maxOutput) : 4096, source: known ? 'model' : 'default' };
}

function resolveModelPrice(provider: ProviderDef, model: string): { in: number; out: number } | undefined {
  const known = provider.models?.find((item) => item.modelId === model);
  const candidate =
    provider.priceSource === 'unknown'
      ? undefined
      : known && known.source !== 'inferred'
        ? { in: known.priceIn, out: known.priceOut }
        : model === provider.defaultModel
          ? provider.prices
          : undefined;
  if (!candidate || !Number.isFinite(candidate.in) || candidate.in < 0 || !Number.isFinite(candidate.out) || candidate.out < 0) {
    return undefined;
  }
  return candidate;
}

/** The only production boundary allowed to invoke a provider adapter. */
export async function* callModel(
  provider: ProviderDef,
  messages: LLMMessage[],
  options: ChatOptions,
  purpose: ModelPurpose = 'agent',
  scopeOverride?: ModelCallScope,
): AsyncGenerator<LLMChunk> {
  const scope = scopeOverride ?? scopes.getStore();
  const signal = scope ? (options.signal ? AbortSignal.any([scope.signal, options.signal]) : scope.signal) : options.signal;
  signal?.throwIfAborted();
  const modelPrice = provider.models?.find((model) => model.modelId === options.model);
  const contextWindow =
    modelPrice && Number.isSafeInteger(modelPrice.contextWindow) && modelPrice.contextWindow > 0 ? modelPrice.contextWindow : undefined;
  const price = resolveModelPrice(provider, options.model);
  const outputLimit = options.maxTokens ?? modelOutputBudget(provider, options.model).limit;
  if (!Number.isSafeInteger(outputLimit) || outputLimit < 0) throw new ModelAdmissionError('无效的模型输出上限');
  const record: ModelCallRecord = {
    id: randomUUID(),
    rootId: scope?.rootId,
    runId: scope?.runId || undefined,
    parentRunId: scope?.parentRunId,
    scope: scope?.runId ? 'run' : 'maintenance',
    turn: scope?.turn,
    purpose,
    providerId: provider.id,
    model: options.model,
    startedAt: Date.now(),
    status: 'running',
    inputEstimate:
      countMessageTokens(messages, provider.tokenizer) +
      estimateTokens(
        JSON.stringify(options.tools?.map((t) => ({ name: t.name, description: t.description, parameters: t.parameters })) ?? []),
      ),
    outputLimit,
    usageStatus: 'unknown',
    priceSource: price ? (provider.priceSource ?? 'configured') : 'unknown',
    priceIn: price?.in,
    priceOut: price?.out,
    ...(contextWindow ? { contextWindow } : {}),
    ...(scope?.cachePrefixHash ? { cachePrefixHash: scope.cachePrefixHash } : {}),
  };
  const certifiedBound = provider.inputTokenUpperBound?.(messages, options);
  const certified = certifiedBound !== undefined && Number.isSafeInteger(certifiedBound) && certifiedBound >= 0;
  const inputUpperBound = certified
    ? (certifiedBound as number)
    : deterministicInputTokenUpperBound(messages, options.tools ?? [], options.responseFormat);
  record.inputUpperBound = inputUpperBound;
  record.inputUpperBoundSource = certified ? 'provider' : 'conservative';
  record.reservedTokens =
    inputUpperBound <= Number.MAX_SAFE_INTEGER - outputLimit ? inputUpperBound + outputLimit : Number.MAX_SAFE_INTEGER;
  if (price && provider.outputLimitGuaranteed) {
    const reserved = (inputUpperBound * price.in + outputLimit * price.out) / 1e6;
    if (Number.isFinite(reserved) && reserved >= 0) record.reservedCost = reserved;
  }
  let release: (() => void) | undefined;
  let started = false;
  let usageChunk: Extract<LLMChunk, { type: 'usage' }> | undefined;
  try {
    release = await scope?.acquire(signal);
    signal?.throwIfAborted();
    scope?.admit?.(record);
    scope?.start(record);
    started = true;
    scope?.input?.(record, messages, options.tools, provider.tokenizer);
    const calls: Extract<LLMChunk, { type: 'tool_call' }>[] = [];
    let ending: Extract<LLMChunk, { type: 'done' }> | undefined;
    for await (const chunk of provider.chat(messages, { ...options, maxTokens: outputLimit, signal })) {
      if (chunk.type === 'usage') {
        usageChunk = chunk;
        absorbUsageChunk(record, chunk);
      }
      if (chunk.type === 'model') record.actualModel = chunk.model;
      if (chunk.type === 'tool_call') {
        calls.push(chunk);
        continue;
      }
      if (chunk.type === 'done') {
        ending = chunk;
        record.finishReason = chunk.reason;
        record.rawFinishReason = chunk.rawReason;
        continue;
      }
      yield chunk;
    }
    signal?.throwIfAborted();
    ending ??= { type: 'done', reason: 'unknown' };
    if (ending.reason === 'blocked') throw new ModelResponseError('OUTPUT_BLOCKED', '模型输出被上游内容策略阻断');
    if (ending.reason === 'length') record.errorCode = 'OUTPUT_TRUNCATED';
    if (ending.reason !== 'length') for (const call of calls) yield call;
    yield { ...ending, ...(ending.reason === 'length' ? { toolCallsTruncated: calls.length > 0 } : {}) };
    record.status = 'completed';
  } catch (error) {
    record.status = signal?.aborted ? 'cancelled' : 'failed';
    record.error = error instanceof Error ? error.message : String(error);
    record.errorCode = (error as { code?: string })?.code;
    throw error;
  } finally {
    release?.();
    if (started) {
      if (record.status === 'running') record.status = 'unknown';
      record.finishedAt = Date.now();
      settleModelRecord(record, usageChunk, price, options.settleUsage);
      scope?.finish(record);
    }
  }
}

export async function callEmbedding(model: string, text: string, request: (signal?: AbortSignal) => Promise<number[]>): Promise<number[]> {
  let vector: number[] = [];
  const adapter: ProviderDef = {
    id: 'embedding',
    label: 'Embedding',
    defaultModel: model,
    priceSource: 'unknown',
    async *chat(_messages, options) {
      vector = await request(options.signal);
      yield { type: 'done' };
    },
  };
  for await (const _chunk of callModel(adapter, [{ role: 'user', content: text }], { model, maxTokens: 0 }, 'embedding')) {
    /* consume the bounded auxiliary request */
  }
  return vector;
}

/** Non-streaming protocol probes retain their SSRF-safe transport and response. */
export async function observeModelRequest<T>(
  providerId: string,
  model: string,
  maxTokens: number,
  request: (signal?: AbortSignal) => Promise<{ value: T; input?: number; output?: number; actualModel?: string }>,
  scopeOverride?: ModelCallScope,
): Promise<T> {
  let value!: T;
  const adapter: ProviderDef = {
    id: providerId,
    label: providerId,
    defaultModel: model,
    priceSource: 'unknown',
    async *chat(_messages, options) {
      const result = await request(options.signal);
      value = result.value;
      if (result.actualModel) yield { type: 'model', model: result.actualModel };
      if (result.input !== undefined && result.output !== undefined) yield { type: 'usage', input: result.input, output: result.output };
      yield { type: 'done' };
    },
  };
  for await (const _chunk of callModel(
    adapter,
    [{ role: 'user', content: 'Provider connection / tool capability probe' }],
    { model, maxTokens },
    'connection_check',
    scopeOverride,
  )) {
    /* consume the explicit maintenance call */
  }
  return value;
}
