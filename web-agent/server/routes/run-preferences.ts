import type { ContextPreset, ReasoningEffortChoice } from '../../contracts/api';
import { RunError } from '../run-types';
import { isContextPreset, isReasoningChoice } from '../usecases/model-defaults';

export interface RunPreferenceInput {
  reasoningEffort?: ReasoningEffortChoice;
  contextPreset?: ContextPreset;
  contextTokens?: number;
}

/** /api/.../runs 与 legacy /chat 共用的模型偏好多态校验。 */
export function parseRunPreferences(body: Record<string, unknown>): RunPreferenceInput {
  let reasoningEffort: ReasoningEffortChoice | undefined;
  if (body.reasoningEffort !== undefined) {
    if (!isReasoningChoice(body.reasoningEffort))
      throw new RunError(400, 'INVALID_INPUT', '思考强度只能是 auto、none、low、medium 或 high');
    reasoningEffort = body.reasoningEffort;
  }
  let contextPreset: ContextPreset | undefined;
  if (body.contextPreset !== undefined) {
    if (!isContextPreset(body.contextPreset) || (body.contextPreset === 'custom' && body.contextTokens === undefined))
      throw new RunError(400, 'INVALID_INPUT', '上下文档位只能是 auto、standard、long 或 max');
    contextPreset = body.contextPreset;
  }
  let contextTokens: number | undefined;
  if (body.contextTokens !== undefined) {
    if (
      typeof body.contextTokens !== 'number' ||
      !Number.isSafeInteger(body.contextTokens) ||
      body.contextTokens < 1_024 ||
      body.contextTokens > 2_000_000
    )
      throw new RunError(400, 'INVALID_INPUT', '上下文 token 必须是 1024–2000000 的整数');
    contextTokens = body.contextTokens;
  }
  return {
    ...(reasoningEffort !== undefined ? { reasoningEffort } : {}),
    ...(contextPreset !== undefined ? { contextPreset } : {}),
    ...(contextTokens !== undefined ? { contextTokens } : {}),
  };
}
