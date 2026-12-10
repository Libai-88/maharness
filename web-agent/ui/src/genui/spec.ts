/**
 * ui/src/genui/spec.ts —— View Spec v1 的确定性校验
 *
 * 原则：工具侧阻断（不产出坏视图），渲染侧降级（坏视图不能吃掉回答）。
 * 这里只做结构/预算/绑定/动作检查，不执行任何模型生成的代码。
 */
import {
  VIEW_CONTAINER_COMPONENTS,
  VIEW_MAX_ACTIONS,
  VIEW_MAX_DEPTH,
  VIEW_MAX_ELEMENTS,
  VIEW_MAX_SPEC_BYTES,
  VIEW_MAX_STATE_BYTES,
  VIEW_SCHEMA_VERSION,
  type ViewAction,
  type ViewPayload,
  type ViewSpec,
  type ViewValue,
} from '@/generated/ui';
import { CATALOG, isComponentName } from './catalog';

import { isRecord, isSafeOpenUrl, issue, validateVisibility, walkValue } from './spec-values';

export type ViewIssueCode =
  | 'not_object'
  | 'bad_version'
  | 'missing_spec'
  | 'missing_meta'
  | 'bad_meta'
  | 'missing_root'
  | 'unknown_root'
  | 'bad_elements'
  | 'unknown_component'
  | 'bad_children'
  | 'missing_child'
  | 'cycle'
  | 'duplicate_child'
  | 'unexpected_children'
  | 'missing_children'
  | 'too_many_elements'
  | 'too_deep'
  | 'too_large'
  | 'bad_visibility'
  | 'state_missing'
  | 'unknown_state_path'
  | 'bad_expression'
  | 'too_many_actions'
  | 'bad_action'
  | 'duplicate_action'
  | 'unknown_action_ref'
  | 'unreachable_element';

export interface ViewIssue {
  code: ViewIssueCode;
  path: string;
  message: string;
}

export interface ViewStats {
  elements: number;
  depth: number;
  specBytes: number;
  stateBytes: number;
  actions: number;
}

export interface ViewValidation {
  ok: boolean;
  issues: ViewIssue[];
  warnings: ViewIssue[];
  stats: ViewStats;
}

interface ValidateOptions {
  /** 已注入的数据根；缺省时 `$state` 绑定一律报错（没有数据就无法保证保真）。 */
  state?: Record<string, unknown>;
}

const ACTION_KINDS = new Set(['prompt', 'open', 'copy', 'export']);
const CONTAINERS = new Set<string>(VIEW_CONTAINER_COMPONENTS);

function bytesOf(value: unknown): number {
  try {
    return new TextEncoder().encode(JSON.stringify(value)).length;
  } catch {
    return Number.POSITIVE_INFINITY;
  }
}

function emptyStats(): ViewStats {
  return { elements: 0, depth: 0, specBytes: 0, stateBytes: 0, actions: 0 };
}

function validateActionValue(kind: string, raw: Record<string, unknown>, path: string, issues: ViewIssue[]) {
  if (kind === 'prompt' && (typeof raw.text !== 'string' || !raw.text.trim())) {
    issues.push(issue('bad_action', `${path}.text`, 'prompt 动作缺少 text'));
  } else if (kind === 'prompt' && typeof raw.text === 'string' && raw.text.length > 2000) {
    issues.push(issue('bad_action', `${path}.text`, 'prompt 动作最多 2000 字'));
  }
  if (kind === 'open') {
    if (typeof raw.url !== 'string' || !raw.url.trim()) {
      issues.push(issue('bad_action', `${path}.url`, 'open 动作缺少 url'));
    } else if (!isSafeOpenUrl(raw.url)) {
      issues.push(issue('bad_action', `${path}.url`, 'open 动作只允许 http(s)/mailto/#material='));
    }
  }
  if ((kind === 'copy' || kind === 'export') && (typeof raw.value !== 'string' || !raw.value)) {
    issues.push(issue('bad_action', `${path}.value`, `${kind} 动作缺少 value`));
  }
}

function validateActions(value: unknown, issues: ViewIssue[], warnings: ViewIssue[]): ViewAction[] {
  if (value === undefined) return [];
  if (!Array.isArray(value)) {
    issues.push(issue('bad_action', 'actions', 'actions 必须是数组'));
    return [];
  }
  if (value.length > VIEW_MAX_ACTIONS) {
    issues.push(issue('too_many_actions', 'actions', `动作最多 ${VIEW_MAX_ACTIONS} 个，实际 ${value.length}`));
  }

  const actions: ViewAction[] = [];
  const ids = new Set<string>();
  value.forEach((raw, index) => {
    const path = `actions[${index}]`;
    if (!isRecord(raw)) {
      issues.push(issue('bad_action', path, '动作必须是对象'));
      return;
    }
    const { id, kind, label } = raw;
    if (typeof id !== 'string' || !id.trim()) {
      issues.push(issue('bad_action', `${path}.id`, '动作缺少 id'));
      return;
    }
    if (ids.has(id)) issues.push(issue('duplicate_action', `${path}.id`, `动作 id 重复：${id}`));
    ids.add(id);
    if (typeof kind !== 'string' || !ACTION_KINDS.has(kind)) {
      issues.push(issue('bad_action', `${path}.kind`, '动作 kind 只允许 prompt/open/copy/export'));
      return;
    }
    if (typeof label !== 'string' || !label.trim()) {
      issues.push(issue('bad_action', `${path}.label`, '动作缺少 label'));
      return;
    }
    validateActionValue(kind, raw, path, issues);
    actions.push(raw as unknown as ViewAction);
  });

  if (actions.length !== value.length) {
    warnings.push(issue('bad_action', 'actions', '部分动作未通过校验，渲染时会被忽略'));
  }
  return actions;
}

function inspectProps(
  props: unknown,
  type: keyof typeof CATALOG,
  path: string,
  state: Record<string, unknown> | undefined,
  actionIds: Set<string>,
  issues: ViewIssue[],
  warnings: ViewIssue[],
): void {
  const spec = CATALOG[type];
  if (props !== undefined) {
    if (!isRecord(props)) {
      issues.push(issue('bad_expression', `${path}.props`, 'props 必须是对象'));
    } else {
      for (const prop of Object.keys(props)) {
        if (!spec.props.includes(prop)) {
          warnings.push(issue('bad_expression', `${path}.props.${prop}`, `${type} 未声明 prop：${prop}`));
        }
      }
      for (const required of spec.required ?? []) {
        if (!(required in props)) {
          warnings.push(issue('bad_expression', `${path}.props.${required}`, `${type} 建议提供 ${required}`));
        }
      }
      walkValue(props, `${path}.props`, state, issues, new WeakSet());
      const action = props.action;
      if (typeof action === 'string' && !actionIds.has(action)) {
        issues.push(issue('unknown_action_ref', `${path}.props.action`, `引用了不存在的动作：${action}`));
      }
    }
  } else {
    for (const required of spec.required ?? []) {
      warnings.push(issue('bad_expression', `${path}.props.${required}`, `${type} 建议提供 ${required}`));
    }
  }
}

function inspectElement(
  element: unknown,
  path: string,
  state: Record<string, unknown> | undefined,
  actionIds: Set<string>,
  issues: ViewIssue[],
  warnings: ViewIssue[],
): { children: string[]; type: string } | null {
  if (!isRecord(element)) {
    issues.push(issue('bad_children', path, '元素必须是对象'));
    return null;
  }
  if (typeof element.type !== 'string' || !isComponentName(element.type)) {
    issues.push(issue('unknown_component', `${path}.type`, `未知组件：${String(element.type)}`));
    return null;
  }
  const spec = CATALOG[element.type];
  const children = element.children;
  if (children !== undefined && (!Array.isArray(children) || children.some((child) => typeof child !== 'string'))) {
    issues.push(issue('bad_children', `${path}.children`, 'children 必须是字符串数组'));
  }
  const childKeys = Array.isArray(children) ? children.filter((child): child is string => typeof child === 'string') : [];

  if (!CONTAINERS.has(element.type) && childKeys.length > 0) {
    issues.push(issue('unexpected_children', `${path}.children`, `${element.type} 不接收 children`));
  }
  if (spec.children === 'one-or-more' && childKeys.length === 0) {
    warnings.push(issue('missing_children', `${path}.children`, `${element.type} 通常需要至少一个子元素`));
  }

  if (element.visible !== undefined) {
    validateVisibility(element.visible, `${path}.visible`, state, issues);
  }

  inspectProps(element.props, element.type, path, state, actionIds, issues, warnings);

  return { children: childKeys, type: element.type };
}

function validateTree(
  elements: Record<string, unknown>,
  root: string,
  state: Record<string, unknown> | undefined,
  actionIds: Set<string>,
  issues: ViewIssue[],
  warnings: ViewIssue[],
  stats: ViewStats,
): void {
  const visited = new Set<string>();
  const stack = new Set<string>();

  const visit = (key: string, depth: number) => {
    if (stack.has(key)) {
      issues.push(issue('cycle', `spec.elements.${key}`, `元素存在环：${key}`));
      return;
    }
    if (visited.has(key)) {
      issues.push(issue('duplicate_child', `spec.elements.${key}`, `元素被多个父节点引用：${key}`));
      return;
    }
    const element = elements[key];
    if (element === undefined) {
      issues.push(issue('missing_child', `spec.elements.${key}`, `子元素不存在：${key}`));
      return;
    }
    if (depth > VIEW_MAX_DEPTH) {
      issues.push(issue('too_deep', `spec.elements.${key}`, `嵌套超过 ${VIEW_MAX_DEPTH} 层`));
      return;
    }
    stats.depth = Math.max(stats.depth, depth);
    visited.add(key);
    stack.add(key);
    const inspected = inspectElement(element, `spec.elements.${key}`, state, actionIds, issues, warnings);
    if (inspected) {
      for (const child of inspected.children) visit(child, depth + 1);
    }
    stack.delete(key);
  };

  visit(root, 1);

  for (const key of Object.keys(elements)) {
    if (!visited.has(key)) {
      warnings.push(issue('unreachable_element', `spec.elements.${key}`, `元素不可达：${key}`));
    }
  }
}

/**
 * 校验 spec。`state` 传了就做严格绑定检查；没传时 `$state` 报 state_missing。
 */
export function validateSpec(spec: unknown, options: ValidateOptions = {}): ViewValidation {
  const issues: ViewIssue[] = [];
  const warnings: ViewIssue[] = [];
  const stats = emptyStats();
  stats.stateBytes = bytesOf(options.state ?? {});

  if (!isRecord(spec)) {
    issues.push(issue('not_object', 'spec', 'spec 必须是对象'));
    return { ok: false, issues, warnings, stats };
  }

  stats.specBytes = bytesOf(spec);
  if (stats.specBytes > VIEW_MAX_SPEC_BYTES) {
    issues.push(issue('too_large', 'spec', `spec 超过 ${VIEW_MAX_SPEC_BYTES} 字节`));
  }
  if (stats.stateBytes > VIEW_MAX_STATE_BYTES) {
    issues.push(issue('too_large', 'state', `state 超过 ${VIEW_MAX_STATE_BYTES} 字节`));
  }

  if (typeof spec.root !== 'string' || !spec.root) {
    issues.push(issue('missing_root', 'spec.root', 'spec 缺少 root'));
  }
  if (!isRecord(spec.elements)) {
    issues.push(issue('bad_elements', 'spec.elements', 'spec.elements 必须是对象'));
    return { ok: false, issues, warnings, stats };
  }

  const elements = spec.elements;
  stats.elements = Object.keys(elements).length;
  stats.actions = 0;
  if (stats.elements > VIEW_MAX_ELEMENTS) {
    issues.push(issue('too_many_elements', 'spec.elements', `元素最多 ${VIEW_MAX_ELEMENTS} 个，实际 ${stats.elements}`));
  }
  if (typeof spec.root !== 'string' || !Object.hasOwn(elements, spec.root)) {
    if (typeof spec.root === 'string' && spec.root) {
      issues.push(issue('unknown_root', 'spec.root', `root 指向不存在的元素：${spec.root}`));
    }
    return { ok: false, issues, warnings, stats };
  }

  const actions = validateActions((spec as { actions?: unknown }).actions, issues, warnings);
  stats.actions = actions.length;
  const actionIds = new Set(actions.map((action) => action.id));

  validateTree(elements, spec.root, options.state, actionIds, issues, warnings, stats);

  return { ok: issues.length === 0, issues, warnings, stats };
}

/** 校验一条完整 payload；`actions` 在 spec 之外（与工具草案一致）。 */
export function validateViewPayload(value: unknown): ViewValidation {
  const issues: ViewIssue[] = [];
  const warnings: ViewIssue[] = [];
  const stats = emptyStats();

  if (!isRecord(value)) {
    issues.push(issue('not_object', 'payload', 'payload 必须是对象'));
    return { ok: false, issues, warnings, stats };
  }

  if (value.v !== VIEW_SCHEMA_VERSION) {
    issues.push(issue('bad_version', 'payload.v', `只支持 v${VIEW_SCHEMA_VERSION}，收到 ${String(value.v)}`));
  }

  const spec = value.spec;
  const state = isRecord(value.state) ? (value.state as Record<string, unknown>) : undefined;
  const actions = value.actions;
  const meta = value.meta;
  if (!isRecord(meta)) {
    issues.push(issue('missing_meta', 'payload.meta', 'payload 缺少 meta'));
  } else if (meta.generatedBy !== 'tool' && meta.generatedBy !== 'model') {
    issues.push(issue('bad_meta', 'payload.meta.generatedBy', 'generatedBy 只允许 tool/model'));
  }

  // actions 是 payload 级字段；合并进 spec 的临时副本，复用同一套检查。
  const specWithActions = isRecord(spec) ? { ...spec, actions } : spec;
  const result = validateSpec(specWithActions, { state });
  issues.push(...result.issues);
  warnings.push(...result.warnings);
  stats.elements = result.stats.elements;
  stats.depth = result.stats.depth;
  stats.specBytes = result.stats.specBytes;
  stats.stateBytes = result.stats.stateBytes;
  stats.actions = result.stats.actions;

  return { ok: issues.length === 0, issues, warnings, stats };
}

/** 把问题压成一行，给 fallback 的标题用。 */
export { isSafeOpenUrl, readStatePath } from './spec-values';

export function firstIssueMessage(validation: ViewValidation): string {
  return validation.issues[0]?.message ?? '视图不可用';
}

export type { ViewPayload, ViewSpec, ViewValue };
