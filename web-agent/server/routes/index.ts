/**
 * server/routes/index.ts —— 路由装配入口
 * 与插件解耦：对话服务通过能力注册表获取（kind=service, id=chat），不认识插件内部实现。
 * 各资源端点按文件拆分（sessions/chat/files/...），此处仅做装配与跨资源共用件
 * （JSON body 解析、健康检查）；共享工具见 shared.ts，L3 缓存预热见 warmup.ts。
 */
import express from 'express';
import type { Express } from 'express';
import type { Kernel } from '../../kernel';
import type { RunRecord } from '../../kernel/run';
import type { RunOptions } from '../../kernel/plugin-api';
import type { Store } from '../db';
import type { ClientTracker } from '../client-tracker';
import { registerHealthRoutes } from './health';
import { registerProviderRoutes } from './providers';
import { registerPersonaRoutes } from './personas';
import { registerSkillRoutes } from './skills';
import { registerMcpAdminRoutes } from './mcp-admin';
import { registerToolOpsRoutes } from './tool-ops';
import { registerObservabilityRoutes } from './observability';
import { registerEvolveRoutes } from './evolve';
import { registerRulesRoutes } from './rules';
import { registerSessionRoutes } from './sessions';
import { registerCacheAdminRoutes } from './cache-admin';
import { registerChatRoutes } from './chat';
import { registerWorkspaceRoutes } from './workspaces';
import { registerFileRoutes } from './files';
import { registerMaterialRoutes } from './materials';
import { registerXlsxRecalcRoute } from './xlsx-recalc';
import { registerOcrRuntimeRoutes } from './ocr-models';
import { registerGitRoutes } from './git';
import { registerConfigRoutes } from './config';
import { registerLocalEngineRoutes } from './local-engines';
import { registerLspServerRoutes } from './lsp-servers';
import { registerCardRoutes } from './cards';
import { registerCodingRoutes } from './coding';
import { registerCodingOpsRoutes } from './coding-ops';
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
import { registerMemoryRoutes } from './memory';
import { registerWorkbenchRoutes } from './workbench';
import { registerExperienceRoutes } from './experience';
import { registerSecurityCenterRoutes } from './security-center';
import { registerSecurityAuditToolRoutes } from './security-audit-tools';
import { registerAutomationNotifyRoutes } from './automation-notify';
import { registerWorkbenchGovernanceRoutes } from './workbench-governance';
import type { Scheduler } from '../scheduler';
import { createHostServices } from '../host/container';
import { getChatRuntime, SseConnectionLimiter, type RouteDeps } from './shared';
import { freehandSystemPrompt, modeOfRecord } from '../host/adapters/chat';
import type { ServerLifecycle } from '../lifecycle';
import { RunService } from '../run-service';
import { registerItemRoutes } from './items';
import { registerRunRoutes } from './runs';
import { getRunner } from './shared';
import { tenantSandboxRoot } from '../tenant-workspace';
import { loadPromptRules } from '../../kernel/rules';
import { runtimeClockContext } from '../runtime-context';
import { activationTools, resolveRoleSurface } from './role-surface';
import { configuredReasoningChoice, resolveReasoningEffort } from '../usecases/model-defaults';
import { registerClaudeImportRoutes } from './claude-import';
import { registerPluginPackageRoutes } from './plugin-packages';
import {
  authorizationContextOf,
  buildContextMessages,
  buildRuleResolution,
  createWorkspaceSnapshots,
  fileUndoHooks,
  readPersonaContext,
  resolveContextWindow,
  resolveRunSurface,
} from './run-assembly';
export { refreshChatProviders, refreshChatPersonas } from './shared';
export {
  buildReadinessSnapshot,
  buildStorageSnapshot,
  readStorageSnapshot,
} from './health';
export type { ReadinessChecks, ReadinessSnapshot, StorageSnapshot, StorageStatus } from './health';
export { STORAGE_CAPACITY_THRESHOLDS } from './health';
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
  const { automations, experience, memory, runTools } = createHostServices(kernel, store, modelScope);
  const { snapshots: workspaceSnapshots, close: closeSnapshots } = createWorkspaceSnapshots(kernel, lifecycle);
  const runs = createRunService(kernel, store, runTools, workspaceSnapshots);
  lifecycle?.defer(() => runs.shutdown());
  runs.attachMaintenance(closeSnapshots);
  const sseLimiter = new SseConnectionLimiter(Math.max(1, kernel.config.get<number>('sse.maxConnections', 8)));
  const cards = new CardsService(kernel, store);
  const coding = new CodingService(kernel, store, cards);
  lifecycle?.defer(() => cards.dispose());
  const deps = buildRouteDeps({
    kernel,
    store,
    tracker,
    scheduler,
    automations,
    experience,
    memory,
    workspaceSnapshots,
    sseLimiter,
    modelScope,
    runs,
    cards,
    coding,
  });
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
    activeRuns: () => runs.active.size,
    sseSize: () => sseLimiter.size,
  });
  registerResourceRoutes(app, deps, runs);
  return { runs, closeStreams: () => sseLimiter.close() };
}

function buildRouteDeps(input: {
  kernel: Kernel;
  store: Store;
  tracker?: ClientTracker;
  scheduler?: Scheduler;
  automations: ReturnType<typeof createHostServices>['automations'];
  experience: ReturnType<typeof createHostServices>['experience'];
  memory?: ReturnType<typeof createHostServices>['memory'];
  workspaceSnapshots: ReturnType<typeof createWorkspaceSnapshots>['snapshots'];
  sseLimiter: SseConnectionLimiter;
  modelScope: () => ReturnType<RunService['maintenanceScope']>;
  runs: RunService;
  cards: CardsService;
  coding: CodingService;
}): RouteDeps {
  const {
    kernel,
    store,
    tracker,
    scheduler,
    automations,
    experience,
    memory,
    workspaceSnapshots,
    sseLimiter,
    modelScope,
    runs,
    cards,
    coding,
  } = input;
  return {
    kernel,
    store,
    tracker,
    ...(scheduler ? { scheduler } : {}),
    automations,
    experience,
    ...(memory ? { memory } : {}),
    workspaceSnapshots,
    sseLimiter,
    modelScope,
    activeRunCount: () => runs.active.size,
    cards,
    coding,
    workspacePermission: (tenantId: string) => runs.workspacePermission(tenantId),
  };
}

function createRunService(
  kernel: Kernel,
  store: Store,
  runTools: ReturnType<typeof createHostServices>['runTools'],
  workspaceSnapshots: ReturnType<typeof createWorkspaceSnapshots>['snapshots'],
): RunService {
  return new RunService({
    projectRoot: kernel.rootDir,
    plugins: kernel.plugins.resolveService('service:task-plugins') as import('../../kernel/task-plugins').TaskPluginService | undefined,
    store,
    runner: () => getRunner(kernel),
    tools: runTools,
    pluginDependencies: () => kernel.config.get<string[]>('plugins.allowedDependencies', []),
    maxDepth: kernel.config.get<number>('agent.maxDelegationDepth', 4),
    executionSlots: kernel.config.get<number>('agent.executionSlots', 16),
    workspace: (tenant) => tenantSandboxRoot(kernel.config.get<string>('sandboxRoot', kernel.rootDir), tenant),
    provider: (session, selected) => resolveRunProvider(kernel, session, selected),
    prepare: buildRunPrepare(kernel, store, runTools, workspaceSnapshots),
  });
}

function resolveRunProvider(kernel: Kernel, session: { provider?: string }, selected?: string) {
  const providers = getChatRuntime(kernel)?.providers ?? [];
  const provider = selected ? providers.find((p) => p.id === selected) : (providers.find((p) => p.id === session.provider) ?? providers[0]);
  return provider ? { id: provider.id, model: provider.defaultModel } : undefined;
}

function buildRunPrepare(
  kernel: Kernel,
  store: Store,
  runTools: ReturnType<typeof createHostServices>['runTools'],
  workspaceSnapshots: ReturnType<typeof createWorkspaceSnapshots>['snapshots'],
): (record: RunRecord) => RunOptions {
  return (record) => {
    const chat = getChatRuntime(kernel);
    const provider = chat?.providers.find((p) => p.id === record.providerId);
    if (!chat || !provider) throw new Error('任务模型供应商不可用，请恢复配置后重试');
    const mode = modeOfRecord(record);
    const contextWindow = resolveContextWindow(provider, record.model, record, kernel);
    const reasoningEffort = resolvePrepareReasoning(kernel, provider, record);
    const { availableTools, initialTools } = resolveRunSurface(record, runTools, contextWindow);
    const roleSurface = resolveRoleSurface(kernel, chat, store, record, availableTools, mode.id === 'minimal');
    const rules = resolveRunRules(kernel, mode, record);
    const activationToolNames = activationTools(initialTools, roleSurface.tools);
    const userContext = mode.surface.personas ? readPersonaContext(chat, record.objective, activationToolNames) : [];
    const stablePersonas = mode.surface.personas ? readPersonaContext(chat, record.objective, activationToolNames, 'stable') : [];
    return {
      provider,
      model: record.model,
      messages: [],
      traceId: record.id,
      ...(mode.id === 'minimal' ? {} : { ruleResolution: buildRuleResolution(record, userContext, rules) }),
      harnessProfile: mode.id === 'minimal' ? 'freehand' : 'guided',
      tools: roleSurface.tools,
      contextWindow,
      ...(reasoningEffort ? { reasoningEffort } : {}),
      systemPrompt: mode.surface.prompt === 'minimal' ? freehandSystemPrompt() : roleSurface.systemPrompt,
      contextMessages: buildContextMessages(mode, stablePersonas, rules, authorizationContextOf(record)),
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
      compactFn: buildRunCompactFn(chat, kernel, provider, record, contextWindow),
    };
  };
}

function resolvePrepareReasoning(
  kernel: Kernel,
  provider: NonNullable<ReturnType<typeof getChatRuntime>>['providers'][number],
  record: RunRecord,
) {
  const modelCap = provider.models?.find((item) => item.modelId === record.model);
  return resolveReasoningEffort(record.reasoningEffort ?? configuredReasoningChoice(kernel.config), {
    ...(modelCap?.reasoning === undefined ? {} : { reasoning: modelCap.reasoning }),
  });
}

function resolveRunRules(kernel: Kernel, mode: ReturnType<typeof modeOfRecord>, record: RunRecord) {
  return kernel.config.get<boolean>('rules.enabled', true) && mode.surface.rules
    ? loadPromptRules({
        dataDir: kernel.paths.data,
        projectRoot: record.authorization.workspace,
        maxChars: Math.max(1000, kernel.config.get<number>('rules.maxChars', 12_000)),
      })
    : { text: '', segments: [], sources: [], resolution: { schemaVersion: 1 as const, applied: [], ignored: [], conflicts: [] } };
}

function buildRunCompactFn(
  chat: NonNullable<ReturnType<typeof getChatRuntime>>,
  kernel: Kernel,
  provider: NonNullable<ReturnType<typeof getChatRuntime>>['providers'][number],
  record: RunRecord,
  contextWindow: number,
): NonNullable<RunOptions['compactFn']> {
  return (history, maxTokens, signal, onUsage, request) =>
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
      .then((result) => result.messages);
}

function registerResourceRoutes(app: Express, deps: RouteDeps, runs: RunService): void {
  registerProviderRoutes(app, deps); // Provider 管理 + 模型列表
  registerCacheAdminRoutes(app, deps); // 缓存降级记忆观测/清除
  registerPersonaRoutes(app, deps); // 人设管理
  registerSkillRoutes(app, deps); // Skills（内置 + 市场）
  registerMcpAdminRoutes(app, deps); // MCP 管理面板（工具策略/重连/Prompt 工作台）
  registerToolOpsRoutes(app, deps); // 工具画像与全局按需禁用
  registerObservabilityRoutes(app, deps); // OTel/成本预算归因/缓存诊断/插件运维
  registerEvolveRoutes(app, deps); // 技能提案（自进化）
  registerRulesRoutes(app, deps); // 用户规则（全局/项目/策略）
  registerSessionRoutes(app, deps); // 会话 CRUD / 消息 / 批量删除
  registerTenantRoutes(app, deps); // OPS-01 租户注册表
  registerScheduleRoutes(app, deps); // 长任务到点续跑
  registerAutomationRoutes(app, deps);
  registerMemoryRoutes(app, deps);
  registerWorkbenchRoutes(app, deps);
  registerExperienceRoutes(app, deps);
  registerSecurityCenterRoutes(app, deps);
  registerChatRoutes(app, deps, runs);
  registerWorkspaceRoutes(app, deps); // 工作区
  registerFileRoutes(app, deps); // 文件 API（沙箱内）
  registerMaterialAndXlsxRoutes(app, deps);
  registerGitRoutes(app, deps); // Git
  registerConfigRoutes(app, deps); // 运行时配置 + 元信息
  registerLocalEngineRoutes(app, deps); // 本地外部引擎配置/状态/探测
  registerLspServerRoutes(app, deps); // LSP 服务器配置/预设/握手测试
  registerPluginRoutes(app, deps); // 插件管理 + 能力注册表
  registerPluginPackageRoutes(app, deps);
  registerClaudeImportRoutes(app, deps);
  registerTraceRoutes(app, deps); // Trace 观测
  registerStatsRoutes(app, deps); // 统计
  registerApprovalRoutes(app, deps); // 审批
  registerCardRoutes(app, deps); // 通用卡片（question/secret/approval）
  registerCodingRoutes(app, deps); // 本地 CodingSession
  registerCodingOpsRoutes(app, deps); // CodingSession 冲突人工解决 / PR 状态同步 / 批量管理
  registerSecurityAuditToolRoutes(app, deps); // 审计保留策略 / Vault 密钥使用追溯
  registerAutomationNotifyRoutes(app, deps); // 外部通知渠道 / 静默 / 抑制 / 升级路由
  registerWorkbenchGovernanceRoutes(app, deps); // 工作台提醒升级 / 项目归档联动 / 模板与批量依赖
  registerEventRoutes(app, deps); // 全局事件流（SSE）
  registerCommandRoutes(app, deps); // 斜杠命令
}

function registerMaterialAndXlsxRoutes(app: Express, deps: RouteDeps): void {
  registerMaterialRoutes(app, deps);
  registerXlsxRecalcRoute(app, deps);
  registerOcrRuntimeRoutes(app, deps);
}
