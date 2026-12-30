import { discoverProviders as discoverEnvProviders } from '../../../core/chat/provider';
import { extractSseDataPayload } from '../../../core/chat/openai-stream-parser';
import { APPROVAL_TIMEOUT } from '../../../core/chat/approvals';
import {
  getProviderHealth as coreGetProviderHealth,
  noteProviderFailure as coreNoteProviderFailure,
  noteProviderSuccess as coreNoteProviderSuccess,
  isAuthError as coreIsAuthError,
  LLMHttpError as CoreLLMHttpError,
} from '../../../core/chat/provider-health';

export type { ProviderConfig } from '../../../core/chat/provider';
export type { CompactOptions, CompactResult } from '../../../core/chat/compact';
export type { ProviderHealth } from '../../../core/chat/provider-health';
export { freehandSystemPrompt, minimalSystemPrompt, HARNESS_PROFILES, resolveHarnessProfile } from '../../../core/chat/profile';
export {
  AGENT_MODE_VERSION,
  FULL_ACCESS_NOTICE_VERSION,
  isAgentMode,
  maxTurnsOf,
  modeFromLegacy,
  modeOfRecord,
  resolveAgentMode,
  toolAllowedByMode,
  toolGroup,
} from '../../../core/chat/mode-policy';

/** Server's single explicit adapter to the chat plugin's implementation. */
export { createCodeModeTool } from '../../../core/code-mode/tool';
export function discoverProviders(): ReturnType<typeof discoverEnvProviders> {
  return discoverEnvProviders();
}

export { APPROVAL_TIMEOUT, extractSseDataPayload };
const getProviderHealth = coreGetProviderHealth;
const noteProviderFailure = coreNoteProviderFailure;
const noteProviderSuccess = coreNoteProviderSuccess;
const isAuthError = coreIsAuthError;
const LLMHttpError = CoreLLMHttpError;

export { getProviderHealth, noteProviderFailure, noteProviderSuccess, isAuthError, LLMHttpError };
export {
  computeToolProfiles,
  filterEnabledTools,
  normalizeDisabledTools,
  readDisabledTools,
  setDisabledTools,
  type ToolProfile,
} from '../../../core/chat/tool-governance';
export { providerRateLimitSnapshot } from '../../../core/chat/provider-rate-limit';
export { subagentCostSnapshot } from '../../../core/subagent/cost-ledger';
