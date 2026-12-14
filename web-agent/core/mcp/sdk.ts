/**
 * MCP 对 core-sdk 的唯一进口面。
 * 传输层与运行时都从这里取能力，避免拆分后每个模块各自 import core-sdk，
 * 把「core 依赖 core-sdk 的文件数」从 1 个膨胀成多个。
 */
export { callModel, currentModelScope, withModelScope } from '../../kernel/core-sdk/model';
export type { ModelCallScope, ProviderGateway } from '../../kernel/core-sdk/model';
export { adminToolDenied } from '../../kernel/core-sdk/tools';
export { isPrivateAddress } from '../../kernel/core-sdk/content';
