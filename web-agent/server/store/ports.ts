/**
 * server/store/ports.ts —— 仓储端口（ADR 0007 / v4 C2）
 *
 * 端口用 `Pick<Store, ...>` 从现有实现推导：实现改签名，端口自动跟着改，不会出现
 * "手写接口与实现各说各话"。服务层只依赖端口，换库时换适配器即可。
 */
import type { Store } from '../db';

/** 会话与消息（读多写少，几乎所有页面都要） */
export type SessionPort = Pick<
  Store,
  'createSession' | 'getSession' | 'listSessions' | 'updateSession' | 'countSessions' | 'deleteSessions' | 'touchSession'
> &
  Pick<Store, 'addMessage' | 'listMessages' | 'updateMessageStats'>;

/** Provider 配置（含密钥的加解密由实现负责，端口只承诺行为） */
export type ProviderPort = Pick<Store, 'listProviders' | 'getProvider' | 'upsertProvider' | 'deleteProvider' | 'setProviderEnabled'>;

/** 模型与能力画像 */
export type ModelPort = Pick<Store, 'listModels' | 'upsertModels' | 'updateModel'>;

/** 任务事实源（事件、断点、账本都在这里，端口直接复用仓库类型） */
export type RunPort = Store['runs'];

/** 租户配额与聚合 */
export type TenantPort = Pick<Store, 'getTenant' | 'aggregateSessions'>;

export interface StorePorts {
  sessions: SessionPort;
  providers: ProviderPort;
  models: ModelPort;
  runs: RunPort;
  tenants: TenantPort;
}

/** 运行服务实际使用的 Store 面：会话、工具效应、模型记账与任务事实源。 */
export type RunEnvironmentStore = Pick<
  Store,
  | 'getTenant'
  | 'aggregateSessions'
  | 'updateSession'
  | 'addMessage'
  | 'touchSession'
  | 'listMessages'
  | 'hasPendingToolEffects'
  | 'peekToolEffect'
  | 'claimToolEffect'
  | 'releaseToolEffect'
  | 'completeToolEffect'
  | 'updateMessageStats'
> & {
  runs: Pick<
    Store['runs'],
    | 'get'
    | 'list'
    | 'byRequest'
    | 'create'
    | 'update'
    | 'append'
    | 'appendStreamEvent'
    | 'active'
    | 'children'
    | 'checkpoint'
    | 'saveCheckpoint'
    | 'transaction'
    | 'artifacts'
    | 'toolCalls'
    | 'startTool'
    | 'finishTool'
    | 'readTool'
    | 'latestTool'
    | 'archiveHistory'
    | 'searchHistory'
    | 'readHistory'
    | 'deliverMessages'
    | 'availableBudget'
    | 'accountAncestors'
    | 'modelReservations'
    | 'modelTokenReservations'
    | 'startModelCall'
    | 'finishModelCall'
    | 'saveModelInput'
    | 'messageByRequest'
    | 'addMessage'
    | 'interruptActive'
    | 'permission'
    | 'setPermission'
    | 'pluginGrant'
    | 'setPluginGrant'
    | 'plugins'
    | 'putPlugins'
    | 'workspacePlugins'
    | 'saveWorkspacePlugin'
    | 'reserveChild'
    | 'reserveChildTokens'
    | 'releaseChild'
  >;
  materials: Pick<Store['materials'], 'validate' | 'attach'>;
};

/** 路由装配面：HTTP 编排实际用到的 Store 成员；runs/evidence 仍复用服务层要求的完整仓库契约。 */
export type RouteStore = Pick<
  Store,
  | 'addWorkspace'
  | 'aggregateSessions'
  | 'appendAuthorizationAudit'
  | 'authorizationAuditStats'
  | 'clearSessionMessages'
  | 'countSessions'
  | 'countSessionsForWorkspace'
  | 'countSessionsScoped'
  | 'createApiToken'
  | 'createSession'
  | 'createTenant'
  | 'deletePersona'
  | 'deleteProvider'
  | 'deleteSessions'
  | 'getPersona'
  | 'getProvider'
  | 'getSession'
  | 'getTenant'
  | 'hasTenant'
  | 'listApiTokens'
  | 'listApprovalRequests'
  | 'listMessages'
  | 'listMessagesPage'
  | 'listModels'
  | 'listPersonas'
  | 'listProviders'
  | 'listSessions'
  | 'listSessionsCursorPage'
  | 'listSessionsPage'
  | 'listTenants'
  | 'listWorkspaces'
  | 'queryAuthorizationAudit'
  | 'loadCheckpoint'
  | 'removeWorkspace'
  | 'replaceSessionMessages'
  | 'revokeApiToken'
  | 'touchSession'
  | 'searchSessions'
  | 'setCheckpointRetentionMs'
  | 'setProviderEnabled'
  | 'statsOverview'
  | 'updateModel'
  | 'updateSession'
  | 'updateTenantQuotas'
  | 'upsertModels'
  | 'upsertPersona'
  | 'upsertProvider'
> & {
  setSessionLineage?: (id: string, lineage: import('../../contracts/api').SessionLineagePatch) => void;
  runs: Store['runs'];
  evidence: Store['evidence'];
  materials: Pick<Store['materials'], 'get' | 'register' | 'resolve' | 'validate'>;
  experience: Pick<Store['experience'], 'findings' | 'listReviews'>;
};

/** 安全审计只写一条授权记录，不应迫使路由把整个 Store 传给策略函数。 */
export type AuthorizationAuditStore = Pick<Store, 'appendAuthorizationAudit'>;

/** 对话人设热刷新只读取 DB 人设列表。 */
export type PersonaChatSource = Pick<Store, 'listPersonas'>;

/**
 * Provider 用例实际需要的最小集合（扁平写法，调用点不用改前缀）：
 * 它同时是"这些代码被允许碰哪些表"的书面声明——想摸别的表必须改这个类型。
 */
export type ProviderStore = Pick<
  Store,
  | 'listProviders'
  | 'getProvider'
  | 'upsertProvider'
  | 'deleteProvider'
  | 'setProviderEnabled'
  | 'listModels'
  | 'upsertModels'
  | 'updateModel'
  | 'runs'
>;
