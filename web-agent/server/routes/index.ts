/**
 * server/routes/index.ts —— 路由装配入口
 * 与插件解耦：对话服务通过能力注册表获取（kind=service, id=chat），不认识插件内部实现。
 * 各资源端点按文件拆分（sessions/chat/files/...），此处仅做装配与跨资源共用件
 * （JSON body 解析、健康检查）；共享工具见 shared.ts，L3 缓存预热见 warmup.ts。
 */
import express from 'express';
import { createHash } from 'node:crypto';
import type { Express } from 'express';
import type { Kernel } from '../../kernel';
import type { RunRecord } from '../../kernel/run';
import type { LLMMessage, ProviderDef, ToolDef } from '../../kernel/types';
import type { Store } from '../db';
import type { ClientTracker } from '../client-tracker';
import { registerHealthRoutes } from './health';
import { registerProviderRoutes } from './providers';
import { registerPersonaRoutes } from './personas';
import { registerSkillRoutes } from './skills';
import { registerEvolveRoutes } from './evolve';
import { registerRulesRoutes } from './rules';
import { registerSessionRoutes } from './sessions';
import { registerCacheAdminRoutes } from './cache-admin';
import { registerChatRoutes } from './chat';
import { registerWorkspaceRoutes } from './workspaces';
import { registerFileRoutes } from './files';
import { registerMaterialRoutes } from './materials';
import { registerGitRoutes } from './git';
import { registerConfigRoutes } from './config';
import { registerLocalEngineRoutes } from './local-engines';
import { registerCardRoutes } from './cards';
import { registerCodingRoutes } from './coding';
import { CardsService } from '../cards/cards-service';
import { CodingService } from '../coding/coding-service';
import { registerPluginRoutes } from './plugins';
import { registerTraceRoutes } from './trace';
import { registerStatsRoutes } from './stats';
import { registerApprovalRoutes } from './approvals';
import { registerEventRoutes } from './events';
import { registerCommandRoutes } from './commands';
import { registerTenantRoutes } from './tenants';
import { registerScheduleRoutes } from './schedules';
import { registerAutomationRoutes } from './automations';
import { registerWorkbenchRoutes } from './workbench';
import { registerExperienceRoutes } from './experience';
import type { Scheduler } from '../scheduler';
import { createHostServices } from '../host/container';
import { WorkspaceSnapshots } from '../store/workspace-snapshots';
import { getChatRuntime, SseConnectionLimiter, type RouteDeps } from './shared';
import { freehandSystemPrompt, modeOfRecord, toolAllowedByMode } from '../host/adapters/chat';
import type { ServerLifecycle } from '../lifecycle';
import { RunService } from '../run-service';
import { registerItemRoutes } from './items';
import { registerRunRoutes } from './runs';
import { getRunner } from './shared';
import { tenantSandboxRoot } from '../tenant-workspace';
import {
  loadPromptRules,
  personaRuleDescriptor,
  resolveRuleDescriptors,
  runtimeRuleDescriptor,
  type PromptRulesResult,
} from '../../kernel/rules';
import { runtimeClockContext } from '../runtime-context';
import { firstTurnToolNames, toolCatalogBudget } from '../../kernel/tool-discovery';
import { activationTools, resolveRoleSurface } from './role-surface';
import {
  configuredContextPreset,
  configuredReasoningChoice,
  resolveEffectiveContextWindow,
  resolveReasoningEffort,
} from '../usecases/model-defaults';

export { refreshChatProviders, refreshChatPersonas } from './shared';

export {
  buildReadinessSnapshot,
  buildStorageSnapshot,
  readStorageSnapshot,
} from './health';
export type { ReadinessChecks, ReadinessSnapshot, StorageSnapshot, StorageStatus } from './health';
export { STORAGE_CAPACITY_THRESHOLDS } from './health';

/** 有效配置解析：优先运行快照选择，其次配置 preset，最后按上游模型窗口/兜底值计算。 */
function resolveContextWindow(provider: ProviderDef, model: string, record: RunRecord, kernel: Kernel): number {
  const cap = provider.models?.find((item) => item.modelId === model);
  return resolveEffectiveContextWindow({
    ...(cap?.contextWindow ? { modelWindow: cap.contextWindow } : {}),
    configuredMax: kernel.config.get<number>('context.maxTokens', 60_000),
    configuredPreset: configuredContextPreset(kernel.config),
    override: record.contextTokens ?? record.contextPreset,
  });
}

/** 空文本上下文不发模型：严格 provider 会拒绝空 user 消息；图片-only 上下文保留。 */
function hasContextContent(message: { content: string | null; images?: string[] }): boolean {
  return Boolean(message.images?.length) || Boolean(message.content?.trim());
}

type PersonaContextSource = {
  getUserContext?: (
    activation?: { objective?: string; activeTools?: readonly string[] },
    partition?: 'all' | 'stable' | 'activated',
  ) => LLMMessage[];
};

/** persona 上下文是系统注入的旁路信息；空白文本在这里统一丢弃，避免进入模型请求。 */
function readPersonaContext(
  chat: PersonaContextSource,
  objective: string,
  activeTools: readonly string[],
  partition: 'all' | 'stable' | 'activated' = 'all',
): LLMMessage[] {
  return (chat.getUserContext?.({ objective, activeTools }, partition) ?? []).filter(hasContextContent);
}

/** 首轮工具目录与按 run 授权的工具集；persona 激活只认这一份快照。 */
function resolveRunSurface(record: RunRecord, runTools: () => ToolDef[], contextWindow: number) {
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

/** 规则描述符合并：运行时规则、用户指令、条件人设与工作区规则统一去重。 */
function buildRuleResolution(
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

/** 稳定头上下文：常驻人设、规则段与授权事实；条件人设和时钟走尾部 ephemeral。 */
function buildContextMessages(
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

/** 文件回滚快照：配置读取、启动清理与执行钩子。 */
function createWorkspaceSnapshots(kernel: Kernel, lifecycle?: ServerLifecycle) {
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
  // 进程常驻时也要清理过期快照；unref 不阻止进程退出。
  const timer = setInterval(prune, 6 * 60 * 60 * 1000);
  timer.unref();
  const close = () => clearInterval(timer);
  lifecycle?.defer(close);
  return { snapshots, close };
}

function fileUndoHooks(kernel: Kernel, snapshots: WorkspaceSnapshots, record: RunRecord) {
  const freehand = modeOfRecord(record).id === 'minimal';
  if (!kernel.config.get<boolean>('files.undo.enabled', freehand)) return {};
  return {
    onBeforeMutation: (turn: number) => snapshots.beginTurn(record.id, turn, record.authorization.workspace),
    onSnapshotEnd: (turn: number) => snapshots.endTurn(record.id, turn, record.authorization.workspace),
  };
}

export function registerRoutes(
  app: Express,
  kernel: Kernel,
  store: Store,
  tracker?: ClientTracker,
  scheduler?: Scheduler,
  lifecycle?: ServerLifecycle,
) {
  // 带图消息（最多 4 张 data URL）需要比普通 JSON 更大的请求体上限，仅对发送入口放宽。
  const largeJson = express.json({ limit: '24mb' });
  app.use((req, res, next) => (/^\/api\/(v2\/)?sessions\/[^/]+\/(runs|chat)$/.test(req.path) ? largeJson(req, res, next) : next()));
  app.use(express.json({ limit: '5mb' }));
  const modelScope = () => runs.maintenanceScope();
  const { automations, experience, runTools } = createHostServices(kernel, store, modelScope);
  const { snapshots: workspaceSnapshots, close: closeSnapshots } = createWorkspaceSnapshots(kernel, lifecycle);
  const runs = new RunService({
    projectRoot: kernel.rootDir,
    plugins: kernel.plugins.resolveService('service:task-plugins') as import('../../kernel/task-plugins').TaskPluginService | undefined,
    store,
    runner: () => getRunner(kernel),
    tools: runTools,
    pluginDependencies: () => kernel.config.get<string[]>('plugins.allowedDependencies', []),
    maxDepth: kernel.config.get<number>('agent.maxDelegationDepth', 4),
    executionSlots: kernel.config.get<number>('agent.executionSlots', 16),
    workspace: (tenant) => tenantSandboxRoot(kernel.config.get<string>('sandboxRoot', kernel.rootDir), tenant),
    provider: (session, selected) => {
      const providers = getChatRuntime(kernel)?.providers ?? [];
      const provider = selected
        ? providers.find((p) => p.id === selected)
        : (providers.find((p) => p.id === session.provider) ?? providers[0]);
      return provider ? { id: provider.id, model: provider.defaultModel } : undefined;
    },
    prepare: (record) => {
      const chat = getChatRuntime(kernel);
      const provider = chat?.providers.find((p) => p.id === record.providerId);
      if (!chat || !provider) throw new Error('任务模型供应商不可用，请恢复配置后重试');
      const mode = modeOfRecord(record);
      const contextWindow = resolveContextWindow(provider, record.model, record, kernel);
      const modelCap = provider.models?.find((item) => item.modelId === record.model);
      const reasoningEffort = resolveReasoningEffort(record.reasoningEffort ?? configuredReasoningChoice(kernel.config), {
        ...(modelCap?.reasoning === undefined ? {} : { reasoning: modelCap.reasoning }),
      });
      const { availableTools, initialTools } = resolveRunSurface(record, runTools, contextWindow);
      const roleSurface = resolveRoleSurface(kernel, chat, store, record, availableTools, mode.id === 'minimal');
      const rules =
        kernel.config.get<boolean>('rules.enabled', true) && mode.surface.rules
          ? loadPromptRules({
              dataDir: kernel.paths.data,
              projectRoot: record.authorization.workspace,
              maxChars: Math.max(1000, kernel.config.get<number>('rules.maxChars', 12_000)),
            })
          : { text: '', segments: [], sources: [], resolution: { schemaVersion: 1 as const, applied: [], ignored: [], conflicts: [] } };
      const activationToolNames = activationTools(initialTools, roleSurface.tools);
      const userContext = mode.surface.personas ? readPersonaContext(chat, record.objective, activationToolNames) : [];
      const stablePersonas = mode.surface.personas ? readPersonaContext(chat, record.objective, activationToolNames, 'stable') : [];
      const ruleResolution = buildRuleResolution(record, userContext, rules);
      const authorizationContext = authorizationContextOf(record);
      return {
        provider,
        model: record.model,
        messages: [],
        traceId: record.id,
        ...(mode.id === 'minimal' ? {} : { ruleResolution }),
        harnessProfile: mode.id === 'minimal' ? 'freehand' : 'guided',
        tools: roleSurface.tools,
        contextWindow,
        ...(reasoningEffort ? { reasoningEffort } : {}),
        systemPrompt: mode.surface.prompt === 'minimal' ? freehandSystemPrompt() : roleSurface.systemPrompt,
        contextMessages: buildContextMessages(mode, stablePersonas, rules, authorizationContext),
        ephemeralContext:
          mode.id === 'minimal'
            ? undefined
            : (ctx: { activeTools: readonly string[] }) => [
                ...readPersonaContext(chat, record.objective, ctx.activeTools, 'activated'),
                runtimeClockContext(),
              ],
        maxTurns: record.maxTurns ?? mode.budget.maxTurns,
        ...fileUndoHooks(kernel, workspaceSnapshots, record),
        fallbackProviders: kernel.config
          .get<string[]>('agent.fallbackProviders', [])
          .flatMap((id) => chat.providers.filter((p) => p.id === id && p.id !== provider.id)),
        compactFn: (history, maxTokens, signal, onUsage, request) =>
          chat
            .compactHistory(history, maxTokens ?? contextWindow, {
              provider,
              model: record.model,
              traceId: record.id,
              trace: kernel.trace,
              kernel,
              signal,
              onUsage,
              ...(request ? { reusePrefix: request } : {}),
            })
            .then((result) => result.messages),
      };
    },
  });
  lifecycle?.defer(() => runs.shutdown());
  runs.attachMaintenance(closeSnapshots);
  const sseLimiter = new SseConnectionLimiter(Math.max(1, kernel.config.get<number>('sse.maxConnections', 8)));
  const cards = new CardsService(kernel, store);
  const coding = new CodingService(kernel, store, cards);
  lifecycle?.defer(() => cards.dispose());
  const deps = {
    kernel,
    store,
    tracker,
    ...(scheduler ? { scheduler } : {}),
    automations,
    experience,
    workspaceSnapshots,
    sseLimiter,
    modelScope,
    activeRunCount: () => runs.active.size,
    cards,
    coding,
  };
  registerRunRoutes(app, deps, runs);
  registerItemRoutes(app, deps, runs);
  scheduler?.attach(runs);
  automations.attach(runs);
  scheduler?.attachAutomations(automations);

  registerHealthRoutes(app, {
    kernel,
    store,
    dataDir: kernel.paths.data,
    tracker,
    activeRuns: () => deps.activeRunCount(),
    sseSize: () => deps.sseLimiter?.size ?? 0,
  });

  registerResourceRoutes(app, deps, runs);
  return { runs, closeStreams: () => sseLimiter.close() };
}

function registerResourceRoutes(app: Express, deps: RouteDeps, runs: RunService): void {
  registerProviderRoutes(app, deps); // Provider 管理 + 模型列表
  registerCacheAdminRoutes(app, deps); // 缓存降级记忆观测/清除
  registerPersonaRoutes(app, deps); // 人设管理
  registerSkillRoutes(app, deps); // Skills（内置 + 市场）
  registerEvolveRoutes(app, deps); // 技能提案（自进化）
  registerRulesRoutes(app, deps); // 用户规则（全局/项目/策略）
  registerSessionRoutes(app, deps); // 会话 CRUD / 消息 / 批量删除
  registerTenantRoutes(app, deps); // OPS-01 租户注册表
  registerScheduleRoutes(app, deps); // 长任务到点续跑
  registerAutomationRoutes(app, deps);
  registerWorkbenchRoutes(app, deps);
  registerExperienceRoutes(app, deps);
  registerChatRoutes(app, deps, runs);
  registerWorkspaceRoutes(app, deps); // 工作区
  registerFileRoutes(app, deps); // 文件 API（沙箱内）
  registerMaterialRoutes(app, deps);
  registerGitRoutes(app, deps); // Git
  registerConfigRoutes(app, deps); // 运行时配置 + 元信息
  registerLocalEngineRoutes(app, deps); // 本地外部引擎配置/状态/探测
  registerPluginRoutes(app, deps); // 插件管理 + 能力注册表
  registerTraceRoutes(app, deps); // Trace 观测
  registerStatsRoutes(app, deps); // 统计
  registerApprovalRoutes(app, deps); // 审批
  registerCardRoutes(app, deps); // 通用卡片（question/secret/approval）
  registerCodingRoutes(app, deps); // 本地 CodingSession
  registerEventRoutes(app, deps); // 全局事件流（SSE）
  registerCommandRoutes(app, deps); // 斜杠命令
}

/** 授权上下文是模型必须知道的运行事实；freehand 也只保留这一条系统消息。 */
function userInstructionDescriptor(record: RunRecord) {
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

function authorizationContextOf(record: RunRecord) {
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
