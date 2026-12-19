import type { RunRecord } from '../../kernel/run';
import type { CreateRunInput } from './create';

export function preferenceFingerprint(input: CreateRunInput): unknown[] {
  return [input.reasoningEffort ?? null, input.contextPreset ?? null, input.contextTokens ?? null];
}

export function preferenceFields(input: CreateRunInput): Partial<RunRecord> {
  const fields: Partial<RunRecord> = {};
  if (input.reasoningEffort) fields.reasoningEffort = input.reasoningEffort;
  if (input.contextPreset) fields.contextPreset = input.contextPreset;
  if (input.contextTokens) fields.contextTokens = input.contextTokens;
  return fields;
}
