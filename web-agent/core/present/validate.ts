/**
 * core/present/validate.ts —— 服务端视图门禁（与前端 spec.ts 同规则的最小集合）。
 *
 * 前端仍会再校验一次；这里先挡住明显超限/未知组件/断引用，
 * 避免把坏 payload 送进 SSE 和消息表。
 */
import type { ViewAction, ViewPayload, ViewValue } from '../../contracts/ui';
import {
  VIEW_CONTAINER_COMPONENTS,
  VIEW_MAX_ACTIONS,
  VIEW_MAX_DEPTH,
  VIEW_MAX_ELEMENTS,
  VIEW_MAX_SPEC_BYTES,
  VIEW_MAX_STATE_BYTES,
  VIEW_SCHEMA_VERSION,
} from '../../contracts/ui';

const COMPONENTS = new Set([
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
]);
const CONTAINERS = new Set<string>(VIEW_CONTAINER_COMPONENTS);

const ACTION_KINDS = new Set(['prompt', 'open', 'copy', 'export']);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function bytes(value: unknown): number {
  try {
    return new TextEncoder().encode(JSON.stringify(value)).byteLength;
  } catch {
    return Number.POSITIVE_INFINITY;
  }
}

/** JSON Pointer（RFC 6901）读取；`/` 前缀可省略，支持 ~0/~1。 */
export function readStatePath(state: unknown, path: string): unknown {
  if (path === '' || path === '/') return state;
  if (!path.startsWith('/')) return undefined;
  let current: unknown = state;
  for (const raw of path.slice(1).split('/')) {
    let key: string;
    try {
      key = decodeURIComponent(raw).replace(/~1/g, '/').replace(/~0/g, '~');
    } catch {
      return undefined;
    }
    if (Array.isArray(current)) {
      const index = Number(key);
      if (!Number.isInteger(index) || index < 0 || index >= current.length) return undefined;
      current = current[index];
      continue;
    }
    if (!isRecord(current) || !Object.hasOwn(current, key)) return undefined;
    current = current[key];
  }
  return current;
}

function safeOpenUrl(url: string): boolean {
  return /^(https?:\/\/|mailto:|#material=)/i.test(url.trim());
}

function walkValue(value: unknown, state: unknown, issues: string[], path: string): void {
  if (Array.isArray(value)) {
    for (const [index, item] of value.entries()) walkValue(item, state, issues, `${path}/${index}`);
    return;
  }
  if (!isRecord(value)) return;
  if (typeof value.$state === 'string') {
    if (readStatePath(state, value.$state) === undefined) issues.push(`unknown_state_path: ${path} -> ${value.$state}`);
    return;
  }
  if (value.$literal !== undefined) {
    walkValue(value.$literal, state, issues, `${path}/$literal`);
    return;
  }
  if (value.$format !== undefined) {
    walkValue(value.$format, state, issues, `${path}/$format`);
    walkValue(value.value, state, issues, `${path}/value`);
    return;
  }
  if (value.$item === true || value.$index === true) return;
  for (const [key, child] of Object.entries(value)) walkValue(child, state, issues, `${path}/${key}`);
}

function validateActionKind(action: Record<string, unknown>, issues: string[]): void {
  if (typeof action.kind !== 'string' || !ACTION_KINDS.has(action.kind)) issues.push(`bad_action_kind: ${action.id}`);
}

function validateActionLabel(action: Record<string, unknown>, issues: string[]): void {
  if (typeof action.label !== 'string' || !action.label.trim()) issues.push(`missing_action_label: ${action.id}`);
}

function validateActionTarget(action: Record<string, unknown>, issues: string[]): void {
  if (action.kind === 'open' && (typeof action.url !== 'string' || !safeOpenUrl(action.url))) issues.push(`unsafe_open_url: ${action.id}`);
  if (action.kind === 'prompt' && (typeof action.text !== 'string' || !action.text.trim())) issues.push(`bad_prompt_text: ${action.id}`);
  if (action.kind === 'prompt' && typeof action.text === 'string' && action.text.length > 2000)
    issues.push(`prompt_too_long: ${action.id}`);
  if ((action.kind === 'copy' || action.kind === 'export') && (typeof action.value !== 'string' || !action.value))
    issues.push(`missing_action_value: ${action.id}`);
}

function validateAction(action: Record<string, unknown>, issues: string[]): void {
  validateActionKind(action, issues);
  validateActionLabel(action, issues);
  validateActionTarget(action, issues);
}

function actionList(value: unknown, issues: string[]): ViewAction[] {
  const actions = Array.isArray(value) ? (value as ViewAction[]) : [];
  if (value !== undefined && !Array.isArray(value)) issues.push('invalid_actions');
  if (actions.length > VIEW_MAX_ACTIONS) issues.push(`too_many_actions: ${actions.length}`);
  return actions;
}

function validateActions(value: unknown, issues: string[]): Map<string, ViewAction['kind']> {
  const actions = actionList(value, issues);
  const actionIds = new Map<string, ViewAction['kind']>();
  for (const [index, action] of actions.entries()) {
    if (!isRecord(action) || typeof action.id !== 'string' || !action.id.trim()) {
      issues.push(`bad_action: ${index}`);
      continue;
    }
    if (actionIds.has(action.id)) issues.push(`duplicate_action: ${action.id}`);
    actionIds.set(action.id, action.kind);
    validateAction(action, issues);
  }

  return actionIds;
}

function inspectElement(element: Record<string, unknown>, key: string, state: unknown, issues: string[]): unknown[] {
  if (typeof element.type !== 'string' || !COMPONENTS.has(element.type)) issues.push(`unknown_component: ${key}:${String(element.type)}`);
  if (element.props !== undefined) {
    if (!isRecord(element.props)) issues.push(`bad_props: ${key}`);
    else walkValue(element.props, state, issues, `/${key}/props`);
  }
  const children = Array.isArray(element.children) ? element.children : [];
  if (element.children !== undefined && !Array.isArray(element.children)) issues.push(`bad_children: ${key}`);
  if (children.length && typeof element.type === 'string' && !CONTAINERS.has(element.type)) issues.push(`unexpected_children: ${key}`);
  return children;
}

function validateTree(elements: Record<string, unknown>, root: string, state: unknown, issues: string[]): void {
  const visited = new Set<string>();
  const stack = new Set<string>();
  const walk = (key: string, depth: number): void => {
    if (depth > VIEW_MAX_DEPTH) {
      issues.push(`too_deep: ${key}`);
      return;
    }
    if (stack.has(key)) {
      issues.push(`cycle: ${key}`);
      return;
    }
    if (visited.has(key)) {
      issues.push(`duplicate_child: ${key}`);
      return;
    }
    visited.add(key);
    stack.add(key);
    const element = elements[key];
    if (!isRecord(element)) {
      issues.push(`bad_element: ${key}`);
      stack.delete(key);
      return;
    }
    const children = inspectElement(element, key, state, issues);
    for (const child of children) {
      if (typeof child !== 'string' || !Object.hasOwn(elements, child)) {
        issues.push(`missing_child: ${key} -> ${String(child)}`);
        continue;
      }
      walk(child, depth + 1);
    }
    stack.delete(key);
  };
  walk(root, 1);

  for (const key of Object.keys(elements)) if (!visited.has(key)) issues.push(`unreachable_element: ${key}`);
}

function resolveProp(value: unknown, state: unknown): unknown {
  if (!isRecord(value)) return value;
  return typeof value.$state === 'string' ? readStatePath(state, value.$state) : value.$literal;
}

function validateFormFields(fields: unknown, key: string, state: unknown, issues: string[]): void {
  const names = Array.isArray(fields) ? fields.map((field) => (isRecord(field) ? resolveProp(field.name, state) : undefined)) : [];
  if (!names.length || names.some((name) => typeof name !== 'string' || !name.trim()) || new Set(names).size !== names.length) {
    issues.push(`invalid_form_fields: ${key}`);
  }
}

function validateActionRefs(
  elements: Record<string, unknown>,
  actions: Map<string, ViewAction['kind']>,
  state: unknown,
  issues: string[],
): void {
  for (const [key, element] of Object.entries(elements)) {
    if (!isRecord(element) || (element.type !== 'Button' && element.type !== 'Form')) continue;
    const props = isRecord(element.props) ? element.props : {};
    const action = resolveProp(props.action, state);
    if (typeof action === 'string' && !actions.has(action)) issues.push(`unknown_action_ref: ${key} -> ${action}`);
    if (element.type === 'Form') {
      if (typeof action !== 'string' || actions.get(action) !== 'prompt') issues.push(`form_requires_action: ${key}`);
      validateFormFields(resolveProp(props.fields, state), key, state, issues);
    }
  }
}

function validateMeta(meta: unknown, issues: string[]): void {
  if (!isRecord(meta) || typeof meta.createdAt !== 'number' || !['tool', 'model'].includes(String(meta.generatedBy))) {
    issues.push('invalid_meta');
  }
}

function validateSize(spec: unknown, elements: Record<string, unknown>, value: unknown, issues: string[]) {
  const keys = Object.keys(elements);
  if (keys.length > VIEW_MAX_ELEMENTS) issues.push(`too_many_elements: ${keys.length}`);
  if (bytes(spec) > VIEW_MAX_SPEC_BYTES) issues.push('spec_too_large');

  const state = isRecord(value) ? (value as Record<string, ViewValue>) : undefined;
  if (value !== undefined && !state) issues.push('invalid_state');
  if (state && bytes(state) > VIEW_MAX_STATE_BYTES) issues.push('state_too_large');

  return state;
}

export function validateViewPayload(payload: unknown): string[] {
  const issues: string[] = [];
  if (!isRecord(payload)) return ['payload_not_object'];
  if (payload.v !== VIEW_SCHEMA_VERSION) issues.push('unknown_version');
  validateMeta(payload.meta, issues);
  if (!isRecord(payload.spec)) return [...issues, 'missing_spec'];
  const spec = payload.spec;
  if (typeof spec.root !== 'string' || !spec.root) issues.push('missing_root');
  if (!isRecord(spec.elements)) return [...issues, 'missing_elements'];
  const elements = spec.elements;

  const state = validateSize(spec, elements, payload.state, issues);
  const actionIds = validateActions(payload.actions, issues);

  const root = spec.root;
  if (typeof root !== 'string' || !Object.hasOwn(elements, root)) {
    issues.push(`unknown_root: ${String(root)}`);
    return issues;
  }

  validateTree(elements, root, state, issues);
  validateActionRefs(elements, actionIds, state, issues);

  return [...new Set(issues)];
}

export function assertViewPayload(payload: ViewPayload): ViewPayload {
  const issues = validateViewPayload(payload);
  if (issues.length) throw new Error(issues.join('; '));
  return payload;
}
