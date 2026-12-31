// 服务端同名的线上类型不再手写第二份：单一来源是 contracts/api.ts（ADR 0009），
// 下面这行 re-export 指向生成物；本文件只保留 UI 专有类型与纯前端工具函数。
export type {
  Session,
  SessionPage,
  Message,
  MessagePage,
  ModelInfo,
  ModelCapabilityInfo,
  CacheCapabilityOverrideInfo,
  CacheProfilePreviewInfo,
  CacheHintRouteInfo,
  ProviderInfo,
  ProviderDiagnostic,
  PulledModel,
  BusEvent,
  ReasoningEffortChoice,
  ContextPreset,
} from './generated/contracts';
/** 任务验收信息（与契约里的 TaskVerification 同形，旧名字保留给现有调用点） */

/**
 * 插件贡献的前端标签页（来自 GET /api/nav）。
 * 前端不再为每个插件写组件与分支——插件在 plugin.json 声明 nav 即拥有自己的一页。
 */

/** 自进化：任务后产出的技能提案（采纳才生效） */

/** skills-lock.json 中一条可同步项 */

/** 斜杠命令（命令面板渲染用） */

/** 统计面板：全局概览 / 进程 / 上下文用量 / 缓存命中率 */

// 前端会话中的本地消息（含流式状态与工具调用过程）

/** 子代理类工具 → 群成员名（微信群聊隐喻：调用子代理 = 邀请成员入群） */

/** 是否子代理类工具（群成员发言渲染） */

/** 工具 → 会话头活动状态（像朋友的微信签名：让用户知道 agent 正在忙什么） */

/** 断点状态（checkpoint：任务中断后可继续） */

/** todo 插件：待办看板 / 模型 to do list 卡片 */

/** 文件桥状态（工作台联动状态条使用） */

export type {
  TaskVerificationInfo,
  ProviderForm,
  PersonaInfo,
  PluginInfo,
  PluginDiagnostic,
  PluginNavItem,
  SkillInfo,
  SkillProposal,
  LockSkill,
  LockValidation,
  SkillUsageRow,
  TreeEntry,
  CommandInfo,
  StatsInfo,
  TraceStep,
  ChatMessage,
  ToolStep,
  ToolEvidence,
  ToolWarning,
  ApprovalItem,
  CheckpointInfo,
  BridgeInfo,
} from './types-domain';
export { subagentLabel, isSubagentTool, toolActivityLabel } from './tool-labels';

export type { StepStatus, PlanState, TodoStatus, TodoPriority, TodoCard } from './types-plan';
