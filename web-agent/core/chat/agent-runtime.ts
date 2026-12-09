/**
 * core/chat/agent-runtime.ts —— core/chat 对 kernel/core-sdk 的唯一适配入口。
 *
 * 主循环、模型阶段、工具阶段都从这里取运行时能力；新增依赖先登记在这里，
 * 避免每个阶段模块各自穿透内核边界（框架审计按文件计数）。
 */
export {
  ContextCapacityError,
  classifyError,
  classifyTask,
  describeModelInput,
  isUserMessage,
  shouldRetry,
} from '../../kernel/core-sdk/runtime';
export {
  callModel,
  countMessageTokens,
  estimateTokens,
  modelOutputBudget,
  setModelCallTurn,
  sharedPrefixTokens,
} from '../../kernel/core-sdk/model';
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
  createToolCatalog,
  effectiveToolSideEffect,
  refreshToolCatalog,
  releasedToolNames,
  selectedCapabilityNames,
  shouldJournalToolEffect,
  toolCatalogBudget,
  toolSideEffectLabel,
  verifyTaskContract,
} from '../../kernel/core-sdk/tools';
