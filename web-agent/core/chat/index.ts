import { join } from 'node:path';
import { callModel, type ProviderGateway } from '../../kernel/core-sdk/model';
/**
 * core/chat/index.ts —— 对话引擎插件
 * 证明"连对话都是插件"：本插件通过能力注册表暴露 chat 服务，server 层只认服务接口。
 *
 * 提示词由运行环境与用户明确配置的人设组成。
 * 插件能力通过工具描述与发现接口暴露。
 */
import { SERVICE_KEYS, type Plugin } from '../../kernel/plugin-api';
import { AgentRunner, defaultRunnerFactory, annotateToolDef, redactTraceValue } from './agent';
import { compactHistory } from './compact';
import { routeForCapability, routeForTask, type CapabilityNeed } from './routing';
import { getProviderHealth } from './provider-health';
import { makeBasePrompt } from './prompt';
import { createProvider, discoverProviders, setupEmbedding, type ProviderConfig } from './provider';
import { createResultTool } from './result-tool';
import { createPresentViewTool } from '../present';
import { personaContextParts, type PersonaContextPartition } from './persona-context';
import type { PersonaActivationContext } from './persona-activation';
// 审批共享板：挂起清单要能经服务接口暴露（刷新页面后审批卡原位复原，不再"卡没了但服务端还在等"）
import { globalApprovalBoard, type PendingApproval } from './approvals';
import { globalCardBoard } from './cards';
import { type CardRuntimeService, cardServiceMethods } from './card-service';
import { createCardTools } from './card-tools';
import { clearDisabledHints, configureHintStore, listDisabledHints, type DisabledHintRoute } from './cache/request-hints';
import { previewWithConfig, type CacheProfilePreview, type CacheProfilePreviewInput } from './cache/diagnostics';

export { makeBasePrompt } from './prompt';
const CARD_TOOLS = createCardTools(globalCardBoard);
type ChatCtx = Parameters<NonNullable<Plugin['onLoad']>>[0];

function wireCardBoard(bus: ChatCtx['bus']): void {
  globalCardBoard.onRegister = (card) => bus.emit({ type: 'chat.card.register', data: card, ts: Date.now() });
  globalCardBoard.onResolve = (event) => bus.emit({ type: 'chat.card.resolve', data: event, ts: Date.now() });
}

function registerCoreTools(ctx: ChatCtx): void {
  const envResident = process.env.PRESENT_VIEW_RESIDENT !== '0';
  const presentResident = ctx.kernel.config.get<boolean>('present_view.resident', envResident) === true;
  for (const tool of [createResultTool(), createPresentViewTool(presentResident), ...CARD_TOOLS]) {
    ctx.register({ kind: 'tool', tool });
  }
}

export default {
  id: 'chat',
  name: '对话引擎',
  version: '0.1.0',
  async onLoad(ctx) {
    configureHintStore(join(ctx.kernel.paths.data, 'cache-hints.json'));
    const providers = discoverProviders().map(createProvider);
    const embeddingService = setupEmbedding(ctx); // 配置了 EMBEDDING_* 则激活 L1 语义缓存
    // 审批审计走事件总线：审计钩子必须挂在**当前插件实例**的审批板上（内容快照是另一份模块），
    // 宿主持久化订阅总线即可，不必把审计方法塞进对话端口。
    globalApprovalBoard.onRegister = (approval) => ctx.bus.emit({ type: 'chat.approval.register', data: approval, ts: Date.now() });
    globalApprovalBoard.onResolve = (id, approved, reason) =>
      ctx.bus.emit({ type: 'chat.approval.resolve', data: { id, approved, reason }, ts: Date.now() });
    globalApprovalBoard.onWithdraw = (id) => ctx.bus.emit({ type: 'chat.approval.withdraw', data: { id }, ts: Date.now() });
    wireCardBoard(ctx.bus);
    if (embeddingService) {
      ctx.register({ kind: 'service', service: { id: 'embedding', instance: embeddingService } });
    }
    const runner = new AgentRunner(ctx.kernel, ctx.bus);

    // ---- 执行循环即插件：把默认循环注册为 service:runner ----
    // 内核不含循环，只提供原语；本插件提供【默认实现】。任何插件以更高优先级
    // 提供同一键即可整体替换循环（ReAct/Reflexion/两段式…），顶层对话/子代理/并行
    // 三条路径统一经 resolveRunner() 取循环——替换一次全局生效。
    // priority 0 = 与内核内置子系统同权；后到者不静默顶掉（同优先级先到者胜）。
    ctx.provide(SERVICE_KEYS.runner, defaultRunnerFactory, 0);

    const service: {
      providers: ReturnType<typeof createProvider>[];
      runner: AgentRunner;
      userPersonas: { name: string; content: string }[];
      setProviders: (cfgs: ProviderConfig[]) => void;
      setPersonas: (list: { name: string; content: string }[]) => void;
      getRuntimePrompt: () => string;
      getUserContext: (
        activation?: PersonaActivationContext,
        partition?: PersonaContextPartition,
      ) => import('../../kernel/plugin-api').LLMMessage[];
      /** 挂起审批清单（可按会话过滤）：前端刷新后据此恢复审批卡 */
      listApprovals: (sessionId?: string) => PendingApproval[];
      // 供 server 层使用的服务方法（避免直接 import core/chat 子模块）
      compactHistory: typeof compactHistory;
      annotateToolDef: typeof annotateToolDef;
      routeForTask: typeof routeForTask;
      listHints: () => DisabledHintRoute[];
      clearHints: (providerId?: string, model?: string) => DisabledHintRoute[];
      previewProfile: (input: Omit<CacheProfilePreviewInput, 'policy'>) => CacheProfilePreview;
    } & CardRuntimeService = {
      providers,
      runner,
      userPersonas: [],
      setProviders(cfgs: ProviderConfig[]) {
        service.providers = cfgs.map(createProvider);
        ctx.logger.info(
          service.providers.length
            ? `Provider 已热更新: ${service.providers.map((p) => `${p.label}(${p.defaultModel})`).join(', ')}`
            : 'Provider 已清空（请在网页端设置中添加）',
        );
      },
      setPersonas(list) {
        service.userPersonas = list;
        ctx.logger.info(`人设已热更新: ${list.map((p) => p.name).join(', ') || '无'}`);
      },
      getRuntimePrompt: makeBasePrompt,
      getUserContext: (activation?: PersonaActivationContext, partition: PersonaContextPartition = 'all') => {
        const parts = personaContextParts(
          service.userPersonas,
          ctx.kernel.plugins.capabilities('persona').map((cap) => cap.persona),
          activation,
        );
        if (partition === 'stable') return parts.stable;
        if (partition === 'activated') return parts.activated;
        return [...parts.stable, ...parts.activated];
      },
      /** 挂起审批清单（可按会话过滤）：前端首屏/刷新后据此恢复审批卡 */
      listApprovals: (sessionId?: string): PendingApproval[] =>
        globalApprovalBoard.listPending(sessionId).map((a) => ({ ...a, args: redactTraceValue(a.args) })),
      ...cardServiceMethods(),
      // 供 server 层使用的服务方法（避免直接 import core/chat 子模块）
      compactHistory,
      annotateToolDef,
      routeForTask,
      listHints: () => listDisabledHints(),
      clearHints: (providerId?: string, model?: string) => {
        clearDisabledHints(providerId, model);
        return listDisabledHints();
      },
      previewProfile: (input) => previewWithConfig((key, fallback) => ctx.kernel.config.get(key, fallback), input),
    };

    // ---- 角色注册表：内置主代理角色 + handoff_to 移交工具 ----
    // 角色=插件（万物皆插件）：任意插件可注册角色，角色注册表动态枚举进移交路径。
    // 移交语义（OpenAI Agents SDK handoff 的 maharness 版）：执行器识别 handoff 返回 →
    // 终止当前循环 → 会话记录新角色 → 后续对话由新角色提示词/工具集接管（热切换，无需重启）。
    const roleDefs = () => ctx.kernel.plugins.capabilities('role').map((c) => c.role);
    ctx.register({
      kind: 'role',
      role: {
        id: 'main',
        name: '主代理',
        description: '默认主代理：通用对话、文件操作、规划与执行。任务完成后交回主代理用 role=main。',
        systemPrompt: makeBasePrompt(),
        tools: 'all',
      },
    });
    ctx.register({
      kind: 'tool',
      tool: {
        version: '2.0.0',
        permissions: [],
        name: 'handoff_to',
        risk: 'low',
        costHint: 'low',
        sideEffect: 'none',
        output: '{handedOff, role, name}',
        outputSchema: {
          type: 'object',
          required: ['handedOff', 'role', 'name'],
          properties: { handedOff: { type: 'boolean' }, role: { type: 'string' }, name: { type: 'string' } },
        },
        description:
          '把当前任务移交给指定角色（专业化分工）：移交后本代理立即停止，后续对话由目标角色接管（其提示词与工具集热切换，无需重启）。' +
          '适用：任务类型超出本角色定位（如深度编码/审查/规划）；移交时说明任务目标、已完成与未完成的部分、对新角色的要求。' +
          '角色不存在时错误信息会列出当前全部可用角色。交回主代理：role=main。',
        parameters: {
          type: 'object',
          properties: {
            role: { type: 'string', description: '目标角色 id（可用角色见错误提示）' },
            objective: { type: 'string', description: '移交说明：任务目标、已完成部分、未完成部分、对新角色的要求（≤500 字）' },
          },
          required: ['role', 'objective'],
        },
        async handler(args: { role?: string; objective?: string }) {
          const role = String(args.role ?? '').trim();
          const objective = String(args.objective ?? '').trim();
          if (!role) return { ok: false, error: '缺少 role' };
          if (!objective) return { ok: false, error: '缺少 objective（说明任务目标与已完成/未完成部分）' };
          const defs = roleDefs();
          const def = defs.find((r) => r.id === role);
          if (!def) {
            return {
              ok: false,
              error: `角色不存在: ${role}。可用角色: ${defs.map((r) => `${r.id}(${r.name})`).join('、') || '无（仅主代理可用 main）'}`,
            };
          }
          return {
            ok: true,
            data: { handedOff: true, role: def.id, name: def.name },
            handoff: { role: def.id, objective },
          };
        },
      },
    });

    ctx.register({
      kind: 'service',
      service: { id: 'chat', instance: service },
    });

    const providerGateway: ProviderGateway = {
      call: callModel,
      providers: () => service.providers,
      getProvider: (id) => service.providers.find((provider) => provider.id === id),
      models: (providerId) =>
        service.providers
          .filter((provider) => !providerId || provider.id === providerId)
          .flatMap((provider) =>
            (provider.models ?? []).map((model) => ({
              providerId: provider.id,
              providerLabel: provider.label,
              model,
            })),
          ),
      routeTask: (taskText, routing) => routeForTask(taskText, routing, service.providers),
      routeCapability: (need, current) => routeForCapability(need as CapabilityNeed, service.providers, current),
      health: (providerId) => getProviderHealth(providerId),
      embedding: () => embeddingService ?? undefined,
    };
    ctx.register({ kind: 'service', service: { id: 'provider-gateway', instance: providerGateway } });
    // standard/full 默认常驻 present_view（schema ≤250 token，省掉每会话 manage_tools 往返）；
    // minimal 由模式授权过滤掉该工具；config 或 PRESENT_VIEW_RESIDENT=0 可回退到发现式。
    registerCoreTools(ctx);
    ctx.logger.info(
      providers.length
        ? `已加载 Provider: ${providers.map((p) => `${p.label}(${p.defaultModel})`).join(', ')}`
        : '未发现 LLM Provider——请在网页端「设置」中添加',
    );
  },
} satisfies Plugin;
