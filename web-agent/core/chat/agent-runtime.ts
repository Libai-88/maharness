/**
 * core/chat/agent-runtime.ts —— core/chat 对 kernel/core-sdk 的唯一适配入口。
 *
 * 主循环、模型阶段、工具阶段都从这里取运行时能力；新增依赖先登记在这里，
 * 避免每个阶段模块各自穿透内核边界（框架审计按文件计数）。
 */
export {
  acquireWriteLock,
  ContextCapacityError,
  classifyError,
  classifyTask,
  describeModelInput,
  isUserMessage,
  sharedSingleton,
  shouldRetry,
} from '../../kernel/core-sdk/runtime';
export {
  allocateTokenBudget,
  callEmbedding,
  callModel,
  countMessageTokens,
  DEFAULT_CONTEXT_TOKENS,
  estimateTokens,
  inferCapabilities,
  ModelResponseError,
  modelOutputBudget,
  normalizeFinishReason,
  type ProviderGateway,
  setModelCallTurn,
  sharedPrefixTokens,
  type TokenizerAdapter,
} from '../../kernel/core-sdk/model';

/** provider 的上下文溢出信号：不同厂商的状态码/文案不一致，统一按稳定片段识别。 */
export function isContextOverflowError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error ?? '');
  const code = (error as { code?: string } | null)?.code;
  return (
    code === 'context_length_exceeded' ||
    code === 'CONTEXT_OVERFLOW' ||
    /context[_ -]?(?:length|window)|maximum context|prompt is too long|too many tokens|输入.{0,8}(?:过长|超限)|上下文.{0,8}(?:超|满|过长)/i.test(
      message,
    )
  );
}
export {
  redactTraceValue,
  scanValueForWarnings,
  shouldScanToolContent,
  summarizeWarnings,
  validateAgainstSchema,
  validateToolArguments,
} from '../../kernel/core-sdk/content';
export {
  CATALOG_MANAGER_TOOLS,
  capabilityConflicts,
  catalogToolEnabled,
  createToolCatalog,
  effectiveToolSideEffect,
  enabledToolNames,
  refreshToolCatalog,
  releasedToolNames,
  resultPage,
  selectedCapabilityNames,
  shouldJournalToolEffect,
  toolCatalogBudget,
  toolSideEffectLabel,
  usageExample,
  usageOf,
  verifyTaskContract,
} from '../../kernel/core-sdk/tools';
