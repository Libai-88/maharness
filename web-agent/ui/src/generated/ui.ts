// 生成物，请勿手改。源：contracts/ui.ts（node scripts/check-contracts.mjs --write）

/**
 * contracts/ui.ts —— 生成式 UI 线上契约 v1（ADR 0013）
 *
 * 硬约束：本文件**只允许**包含类型与常量，不得 import 任何模块。
 * `ui/src/generated/ui.ts` 是它的逐字副本，`scripts/check-contracts.mjs` 负责门禁。
 *
 * 这里只放「模型/工具产出 → 宿主 → 前端」的线上形状；
 * 组件目录、预算与校验规则在 `ui/src/genui/`，不进入线上契约。
 */

/** 视图协议版本。前端遇到更高版本不猜，直接降级。 */
export const VIEW_SCHEMA_VERSION = 1;

/** 单视图最多元素数（含 root）。 */
export const VIEW_MAX_ELEMENTS = 80;

/** 单视图 spec / state 的序列化上限（各自 24KB）。 */
export const VIEW_MAX_SPEC_BYTES = 24 * 1024;
export const VIEW_MAX_STATE_BYTES = 24 * 1024;

/** 单视图最多动作数。 */
export const VIEW_MAX_ACTIONS = 12;

/** 单视图最大嵌套深度（root 为第 1 层）。 */
export const VIEW_MAX_DEPTH = 6;

/** 接受子节点的组件。其余组件均为叶节点。 */
export const VIEW_CONTAINER_COMPONENTS = ['Stack', 'Grid', 'Card', 'Tabs'] as const;

/** 前后端唯一组件白名单：服务端校验与前端目录都从这里取，禁止再维护第二份。 */
export const VIEW_COMPONENT_NAMES = [
  ...VIEW_CONTAINER_COMPONENTS,
  'Text',
  'List',
  'KeyValue',
  'Metric',
  'Badge',
  'Table',
  'Timeline',
  'Chart',
  'Progress',
  'Diff',
  'Media',
  'FileTree',
  'SourceList',
  'Button',
  'Form',
  'Callout',
] as const;

/** 可格式化的展示类型；不参与数据语义，只影响显示。 */
export type ViewFormat = 'percent' | 'currency' | 'number' | 'date';

/**
 * 视图里的值。普通 JSON 之外只允许四种绑定：
 * - `$state`：从宿主注入的 state 按 JSON Pointer 读取；
 * - `$item` / `$index`：列表模板上下文（P1 起由 Renderer 解析）；
 * - `$literal`：显式字面量，避免和绑定对象混淆；
 * - `$format`：对子值做展示格式化。
 */
export type ViewValue =
  | string
  | number
  | boolean
  | null
  | ViewValue[]
  | { [key: string]: ViewValue }
  | { $state: string }
  | { $item: true }
  | { $index: true }
  | { $literal: ViewValue }
  | { $format: ViewFormat; value: ViewValue };

/** 条件显示：布尔，或对某个 state 路径做一次比较。 */
export type ViewVisibility = boolean | { $state: string; eq?: ViewValue; neq?: ViewValue } | ViewVisibility[];

/** 扁平静态树里的一个元素。形状与 json-render 的 UIElement 对齐。 */
export interface ViewElement {
  /** 目录内的组件名；未知组件由前端降级。 */
  type: string;
  props?: Record<string, ViewValue>;
  /** 子元素 key；顺序即渲染顺序。 */
  children?: string[];
  /** 条件显示；缺省为显示。 */
  visible?: ViewVisibility;
}

/** 扁平 spec：root 指向入口，elements 是 id → 元素的映射。 */
export interface ViewSpec {
  root: string;
  elements: Record<string, ViewElement>;
}

/** 动作只做「以用户身份发消息 / 打开 / 复制 / 导出」，不直接执行工具。 */
export type ViewActionKind = 'prompt' | 'open' | 'copy' | 'export';

export interface ViewAction {
  id: string;
  kind: ViewActionKind;
  label: string;
  /** kind=prompt：以用户身份发送的原文。 */
  text?: string;
  /** kind=open：只允许 http(s) / mailto / #material=。 */
  url?: string;
  /** kind=copy|export：要写入剪贴板或文件的文本。 */
  value?: string;
  /** 视觉强调；不参与安全判断。 */
  emphasis?: 'primary' | 'default' | 'quiet';
}

/** 视图来源与时间，用于「数据截至」和回放。 */
export interface ViewMeta {
  generatedBy: 'tool' | 'model';
  createdAt: number;
  sourceToolCallId?: string;
  sourceName?: string;
  truncated?: boolean;
}

/**
 * 一条消息最多一个视图。`v` 是协议版本；`state` 是数据根，
 * 模型只写布局与 `$state` 路径，不重抄表格/数字。
 */
export interface ViewPayload {
  v: typeof VIEW_SCHEMA_VERSION;
  spec: ViewSpec;
  state?: Record<string, ViewValue>;
  actions?: ViewAction[];
  meta: ViewMeta;
}
