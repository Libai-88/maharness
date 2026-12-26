import { createHash } from 'node:crypto';
import type { Kernel } from '../../kernel';
import type { RunRecord } from '../../kernel/run';
import type { LLMMessage, ProviderDef, ToolDef } from '../../kernel/types';
import {
  loadPromptRules,
  personaRuleDescriptor,
  resolveRuleDescriptors,
  runtimeRuleDescriptor,
  type PromptRulesResult,
} from '../../kernel/rules';
import { firstTurnToolNames, toolCatalogBudget } from '../../kernel/tool-discovery';
import { WorkspaceSnapshots } from '../store/workspace-snapshots';
import type { ServerLifecycle } from '../lifecycle';
import { freehandSystemPrompt, modeOfRecord, toolAllowedByMode } from '../host/adapters/chat';
import { configuredContextPreset, resolveEffectiveContextWindow } from '../usecases/model-defaults';

export function resolveContextWindow(provider: ProviderDef, model: string, record: RunRecord, kernel: Kernel): number {
  const cap = provider.models?.find((item) => item.modelId === model);
  return resolveEffectiveContextWindow({
    ...(cap?.contextWindow ? { modelWindow: cap.contextWindow } : {}),
    configuredMax: kernel.config.get<number>('context.maxTokens', 60_000),
    configuredPreset: configuredContextPreset(kernel.config),
    override: record.contextTokens ?? record.contextPreset,
  });
}

function hasContextContent(message: { content: string | null; images?: string[] }): boolean {
  return Boolean(message.images?.length) || Boolean(message.content?.trim());
}

type PersonaContextSource = {
  getUserContext?: (
    activation?: { objective?: string; activeTools?: readonly string[] },
    partition?: 'all' | 'stable' | 'activated',
  ) => LLMMessage[];
};

export function readPersonaContext(
  chat: PersonaContextSource,
  objective: string,
  activeTools: readonly string[],
  partition: 'all' | 'stable' | 'activated' = 'all',
): LLMMessage[] {
  return (chat.getUserContext?.({ objective, activeTools }, partition) ?? []).filter(hasContextContent);
}

export function resolveRunSurface(record: RunRecord, runTools: () => ToolDef[], contextWindow: number) {
  const allowed = record.toolNames?.length ? new Set(record.toolNames) : undefined;
  const mode = modeOfRecord(record);
  const all = runTools().filter((tool) => toolAllowedByMode(mode, tool));
  const availableTools = allowed ? all.filter((tool) => allowed.has(tool.name)) : all;
  const initialTools =
    mode.surface.toolScope === 'shell'
      ? availableTools.map((tool) => tool.name)
      : firstTurnToolNames(availableTools, toolCatalogBudget(contextWindow));
  return { availableTools, initialTools };
}

export function buildRuleResolution(
  record: RunRecord,
  userContext: ReturnType<typeof readPersonaContext>,
  rules: Pick<PromptRulesResult, 'resolution'>,
) {
  const instructionDescriptor = userInstructionDescriptor(record);
  const resolvedRules = resolveRuleDescriptors([
    runtimeRuleDescriptor(),
    instructionDescriptor,
    ...userContext.map(personaRuleDescriptor),
    ...rules.resolution.applied,
  ]);
  return {
    ...resolvedRules,
    ignored: [
      ...rules.resolution.ignored,
      ...resolvedRules.ignored.filter((rule) => !rules.resolution.ignored.some((item) => item.id === rule.id)),
    ],
    conflicts: [...rules.resolution.conflicts, ...resolvedRules.conflicts],
  };
}

export function buildContextMessages(
  mode: ReturnType<typeof modeOfRecord>,
  stablePersonas: ReturnType<typeof readPersonaContext>,
  rules: Pick<PromptRulesResult, 'segments'>,
  authorizationContext: ReturnType<typeof authorizationContextOf>,
): LLMMessage[] {
  if (mode.id === 'minimal') return [authorizationContext];
  return [
    ...stablePersonas,
    ...rules.segments.map((segment) => ({
      role: 'user' as const,
      content: segment.text,
      context: {
        id: segment.descriptor.id,
        source: segment.descriptor.label,
        scope: 'workspace' as const,
        trust: 'user' as const,
        retention: 'required' as const,
      },
    })),
    authorizationContext,
  ];
}

export function createWorkspaceSnapshots(kernel: Kernel, lifecycle?: ServerLifecycle) {
  const snapshots = new WorkspaceSnapshots({
    dataDir: kernel.paths.data,
    projectRoot: kernel.rootDir,
    maxFileBytes: kernel.config.get<number>('files.undo.maxFileBytes', 1_048_576),
    maxFiles: kernel.config.get<number>('files.undo.maxFiles', 20_000),
    maxRunBytes: kernel.config.get<number>('files.undo.maxRunBytes', 268_435_456),
    maxBlobBytes: kernel.config.get<number>('files.undo.maxBlobBytes', 67_108_864),
    maxMergeConcurrency: kernel.config.get<number>('files.undo.mergeConcurrency', 4),
    maxTurns: kernel.config.get<number>('files.undo.maxTurns', 200),
  });
  const prune = () => snapshots.pruneOlderThan(kernel.config.get<number>('files.undo.retentionDays', 7) * 24 * 60 * 60 * 1000);
  prune();
  const timer = setInterval(prune, 6 * 60 * 60 * 1000);
  timer.unref();
  const close = () => clearInterval(timer);
  lifecycle?.defer(close);
  return { snapshots, close };
}

export function fileUndoHooks(kernel: Kernel, snapshots: WorkspaceSnapshots, record: RunRecord) {
  const freehand = modeOfRecord(record).id === 'minimal';
  if (!kernel.config.get<boolean>('files.undo.enabled', freehand)) return {};
  return {
    onBeforeMutation: (turn: number) => snapshots.beginTurn(record.id, turn, record.authorization.workspace),
    onSnapshotEnd: (turn: number) => snapshots.endTurn(record.id, turn, record.authorization.workspace),
  };
}

export function userInstructionDescriptor(record: RunRecord) {
  return {
    id: `user-instruction:${record.id}`,
    label: '当前用户指令',
    source: 'user' as const,
    scope: 'run' as const,
    priority: 900,
    trust: 'user' as const,
    contentHash: createHash('sha256').update(record.objective).digest('hex'),
    active: true,
  };
}

export function authorizationContextOf(record: RunRecord) {
  return {
    role: 'system' as const,
    content: `工作区: ${record.authorization.workspace}\n授权: ${record.authorization.profile}${record.authorization.readOnly ? '；变更需要审批' : ''}`,
    context: {
      id: 'authorization',
      source: 'runtime-authorization',
      scope: 'runtime' as const,
      trust: 'core' as const,
      retention: 'required' as const,
    },
  };
}

export { loadPromptRules, freehandSystemPrompt };
