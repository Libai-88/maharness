import { setMaintenanceModelScope } from '../../kernel/model-call';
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
import { toolsForRoleScope } from '../../kernel/core-sdk/tools';
import type { RunRecord } from '../../kernel/run';
import type { ProviderDef, ToolDef } from '../../kernel/types';
import type { Store } from '../db';
import type { ClientTracker } from '../client-tracker';
import { registerHealthRoutes } from './health';
import { registerProviderRoutes } from './providers';
import { registerPersonaRoutes } from './personas';
import { registerSkillRoutes } from './skills';
import { registerEvolveRoutes } from './evolve';
import { registerRulesRoutes } from './rules';
import { registerSessionRoutes } from './sessions';
import { registerChatRoutes } from './chat';
import { registerWorkspaceRoutes } from './workspaces';
import { registerFileRoutes } from './files';
import { registerMaterialRoutes } from './materials';
import { registerGitRoutes } from './git';
import { registerConfigRoutes } from './config';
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
import { getChatRuntime, SseConnectionLimiter } from './shared';
import { freehandSystemPrompt, HARNESS_PROFILES } from '../host/adapters/chat';
import { activeRunCount } from '../index';
import { RunService } from '../run-service';
import { registerItemRoutes } from './items';
import { registerRunRoutes } from './runs';
import { getRunner } from './shared';
import { tenantSandboxRoot } from '../tenant-workspace';
import { beginRun, endRun } from '../index';
import { loadPromptRules, personaRuleDescriptor, resolveRuleDescriptors, runtimeRuleDescriptor } from '../../kernel/rules';
import { runtimeClockContext } from '../runtime-context';
import { firstTurnToolNames, toolCatalogBudget } from '../../kernel/tool-discovery';

export { refreshChatProviders, refreshChatPersonas } from './shared';

export {
  buildReadinessSnapshot,
  buildStorageSnapshot,
  readStorageSnapshot,
} from './health';
export type { ReadinessChecks, ReadinessSnapshot, StorageSnapshot, StorageStatus } from './health';
export { STORAGE_CAPACITY_THRESHOLDS } from './health';

/** 运行上下文窗口取配置上限与模型声明中较小者。 */
function resolveContextWindow(models: ProviderDef['models'], model: string, configuredMax: number): number {
  return Math.min(configuredMax, models?.find((item) => item.modelId === model)?.contextWindow ?? Number.POSITIVE_INFINITY);
}

/** 首轮工具目录与按 run 授权的工具集；persona 激活只认这一份快照。 */
function resolveRunSurface(record: RunRecord, runTools: () => ToolDef[], contextWindow: number) {
  const allowed = record.toolNames?.length ? new Set(record.toolNames) : undefined;
  const all = runTools();
  const availableTools = allowed ? all.filter((tool) => allowed.has(tool.name)) : all;
  const initialTools =
    record.harnessProfile === 'freehand' ? ['powershell_execute'] : firstTurnToolNames(availableTools, toolCatalogBudget(contextWindow));
  return { availableTools, initialTools };
}

/** handoff 角色接管：会话持久化的 role 决定本轮提示词与工具范围；freehand 保持固定提示词。 */
function resolveRoleSurface(
  kernel: Kernel,
  chat: NonNullable<ReturnType<typeof getChatRuntime>>,
  store: Store,
  record: RunRecord,
  availableTools: ToolDef[],
  freehand: boolean,
): { systemPrompt: string; tools: ToolDef[] } {
  const sessionRole = freehand ? '' : (store.getSession(record.sessionId)?.role ?? '');
  const role = sessionRole
    ? kernel.plugins
        .capabilities('role')
        .map((capability) => capability.role)
        .find((candidate) => candidate.id === sessionRole)
    : undefined;
  return {
    systemPrompt: role ? `${role.systemPrompt}\n\n${chat.getPrompt()}` : chat.getPrompt(),
    tools: toolsForRoleScope(availableTools, role?.tools),
  };
}

/** 文件回滚快照：配置读取、启动清理与执行钩子。 */
function createWorkspaceSnapshots(kernel: Kernel): WorkspaceSnapshots {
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
  setInterval(prune, 6 * 60 * 60 * 1000).unref();
  return snapshots;
}

function fileUndoHooks(kernel: Kernel, snapshots: WorkspaceSnapshots, record: RunRecord) {
  const freehand = record.harnessProfile === 'freehand';
  if (!kernel.config.get<boolean>('files.undo.enabled', freehand)) return {};
  return {
    onBeforeMutation: (turn: number) => snapshots.beginTurn(record.id, turn, record.authorization.workspace),
    onSnapshotEnd: (turn: number) => snapshots.endTurn(record.id, turn, record.authorization.workspace),
  };
}

export function registerRoutes(app: Express, kernel: Kernel, store: Store, tracker?: ClientTracker, scheduler?: Scheduler): RunService {
  app.use(express.json({ limit: '5mb' }));
  const { automations, experience, runTools } = createHostServices(kernel, store);
  const workspaceSnapshots = createWorkspaceSnapshots(kernel);
  const deps = {
    kernel,
    store,
    tracker,
    ...(scheduler ? { scheduler } : {}),
    automations,
    experience,
    workspaceSnapshots,
    sseLimiter: new SseConnectionLimiter(Math.max(1, kernel.config.get<number>('sse.maxConnections', 8))),
    activeRunCount: () => activeRunCount(),
  };
  const runs = new RunService({
    projectRoot: kernel.rootDir,
    plugins: kernel.plugins.resolveService('service:task-plugins') as import('../../kernel/task-plugins').TaskPluginService | undefined,
    store,
    runner: () => getRunner(kernel),
    tools: runTools,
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
      const freehand = record.harnessProfile === 'freehand';
      const contextWindow = resolveContextWindow(provider.models, record.model, kernel.config.get<number>('context.maxTokens', 60_000));
      const { availableTools, initialTools } = resolveRunSurface(record, runTools, contextWindow);
      const roleSurface = resolveRoleSurface(kernel, chat, store, record, availableTools, freehand);
      const rules =
        kernel.config.get<boolean>('rules.enabled', true) && !freehand
          ? loadPromptRules({
              dataDir: kernel.paths.data,
              projectRoot: record.authorization.workspace,
              maxChars: Math.max(1000, kernel.config.get<number>('rules.maxChars', 12_000)),
            })
          : { text: '', segments: [], sources: [], resolution: { schemaVersion: 1 as const, applied: [], ignored: [], conflicts: [] } };
      const userContext = freehand ? [] : (chat.getUserContext?.({ objective: record.objective, activeTools: initialTools }) ?? []);
      const instructionDescriptor = {
        id: `user-instruction:${record.id}`,
        label: '当前用户指令',
        source: 'user' as const,
        scope: 'run' as const,
        priority: 900,
        trust: 'user' as const,
        contentHash: createHash('sha256').update(record.objective).digest('hex'),
        active: true,
      };
      const resolvedRules = resolveRuleDescriptors([
        runtimeRuleDescriptor(),
        instructionDescriptor,
        ...userContext.map(personaRuleDescriptor),
        ...rules.resolution.applied,
      ]);
      const ruleResolution = {
        ...resolvedRules,
        ignored: [
          ...rules.resolution.ignored,
          ...resolvedRules.ignored.filter((rule) => !rules.resolution.ignored.some((item) => item.id === rule.id)),
        ],
        conflicts: [...rules.resolution.conflicts, ...resolvedRules.conflicts],
      };
      const authorizationContext = authorizationContextOf(record);
      return {
        provider,
        model: record.model,
        messages: [],
        traceId: record.id,
        ...(freehand ? {} : { ruleResolution }),
        harnessProfile: record.harnessProfile ?? 'guided',
        tools: roleSurface.tools,
        contextWindow,
        systemPrompt: freehand ? freehandSystemPrompt() : roleSurface.systemPrompt,
        contextMessages: freehand
          ? [authorizationContext]
          : [
              runtimeClockContext(),
              ...userContext,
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
            ],
        toolContext: freehand ? undefined : (tools) => chat.getUserContext?.({ objective: record.objective, activeTools: tools }) ?? [],
        maxTurns: record.maxTurns ?? (freehand ? HARNESS_PROFILES.freehand.maxTurns : kernel.config.get<number>('agent.maxTurns', 30)),
        ...fileUndoHooks(kernel, workspaceSnapshots, record),
        fallbackProviders: kernel.config
          .get<string[]>('agent.fallbackProviders', [])
          .flatMap((id) => chat.providers.filter((p) => p.id === id && p.id !== provider.id)),
        compactFn: (history, maxTokens, signal, onUsage) =>
          chat
            .compactHistory(history, maxTokens ?? kernel.config.get<number>('context.maxTokens', 60_000), {
              provider,
              model: record.model,
              traceId: record.id,
              trace: kernel.trace,
              signal,
              onUsage,
            })
            .then((result) => result.messages),
      };
    },
    activity: (active) => (active ? beginRun() : endRun()),
  });
  runs.attachMaintenance(setMaintenanceModelScope(runs.maintenanceScope()));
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

  registerProviderRoutes(app, deps); // Provider 管理 + 模型列表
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
  registerPluginRoutes(app, deps); // 插件管理 + 能力注册表
  registerTraceRoutes(app, deps); // Trace 观测
  registerStatsRoutes(app, deps); // 统计
  registerApprovalRoutes(app, deps); // 审批
  registerEventRoutes(app, deps); // 全局事件流（SSE）
  registerCommandRoutes(app, deps); // 斜杠命令
  return runs;
}

/** 授权上下文是模型必须知道的运行事实；freehand 也只保留这一条系统消息。 */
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
