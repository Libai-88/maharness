import type { ViewIssue, ViewIssueCode } from './spec';

const FORMATS = new Set(['percent', 'currency', 'number', 'date']);
export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function issue(code: ViewIssueCode, path: string, message: string): ViewIssue {
  return { code, path, message };
}

/** JSON Pointer 读取；支持 ~0/~1 转义。 */
export function readStatePath(state: Record<string, unknown> | undefined, path: string): { found: boolean; value?: unknown } {
  if (!state || !path.startsWith('/')) return { found: false };
  if (path === '/') return { found: true, value: state };
  let current: unknown = state;
  for (const raw of path.slice(1).split('/')) {
    const key = raw.replaceAll('~1', '/').replaceAll('~0', '~');
    if (Array.isArray(current)) {
      const index = Number(key);
      if (!Number.isInteger(index) || index < 0 || index >= current.length) return { found: false };
      current = current[index];
      continue;
    }
    if (!isRecord(current) || !Object.hasOwn(current, key)) return { found: false };
    current = current[key];
  }
  return { found: true, value: current };
}

/** `open` 动作的唯一放行表；javascript:/data: 永远不进来。 */
export function isSafeOpenUrl(url: string): boolean {
  return /^(https?:\/\/|mailto:|#material=)/i.test(url.trim());
}

export function validateVisibility(value: unknown, path: string, state: Record<string, unknown> | undefined, issues: ViewIssue[]): void {
  if (typeof value === 'boolean') return;
  if (Array.isArray(value)) {
    for (const [index, item] of value.entries()) validateVisibility(item, `${path}[${index}]`, state, issues);
    return;
  }
  if (!isRecord(value) || typeof value.$state !== 'string') {
    issues.push(issue('bad_visibility', path, 'visible 只允许布尔、{$state} 或它们的数组'));
    return;
  }
  if (!value.$state.startsWith('/')) {
    issues.push(issue('bad_visibility', `${path}.$state`, 'state 路径必须是 JSON Pointer（以 / 开头）'));
    return;
  }
  if (state && !readStatePath(state, value.$state).found) {
    issues.push(issue('unknown_state_path', `${path}.$state`, `state 里没有 ${value.$state}`));
  }
  for (const key of ['eq', 'neq'] as const) {
    if (key in value) walkValue(value[key], `${path}.${key}`, state, issues, new WeakSet());
  }
}

function validateStateBinding(pointer: unknown, path: string, state: Record<string, unknown> | undefined, issues: ViewIssue[]): void {
  if (typeof pointer !== 'string' || !pointer.startsWith('/')) {
    issues.push(issue('bad_expression', path, 'state 路径必须是 JSON Pointer（以 / 开头）'));
    return;
  }
  if (!state) {
    issues.push(issue('state_missing', path, '视图使用了 $state，但没有注入 state'));
    return;
  }
  if (!readStatePath(state, pointer).found) {
    issues.push(issue('unknown_state_path', path, `state 里没有 ${pointer}`));
  }
}

export function walkValue(
  value: unknown,
  path: string,
  state: Record<string, unknown> | undefined,
  issues: ViewIssue[],
  seen: WeakSet<object>,
): void {
  if (value === null || typeof value !== 'object') return;
  if (seen.has(value)) {
    issues.push(issue('bad_expression', path, 'props 里存在循环引用'));
    return;
  }
  seen.add(value);

  if (Array.isArray(value)) {
    for (const [index, item] of value.entries()) walkValue(item, `${path}[${index}]`, state, issues, seen);
    return;
  }

  const record = value as Record<string, unknown>;
  if ('$state' in record) {
    validateStateBinding(record.$state, `${path}.$state`, state, issues);
    return;
  }

  if ('$literal' in record) {
    walkValue(record.$literal, `${path}.$literal`, state, issues, seen);
    return;
  }

  if ('$format' in record) {
    if (typeof record.$format !== 'string' || !FORMATS.has(record.$format)) {
      issues.push(issue('bad_expression', `${path}.$format`, '未知的格式化类型'));
    }
    if (!('value' in record)) {
      issues.push(issue('bad_expression', `${path}.value`, '$format 缺少 value'));
      return;
    }
    walkValue(record.value, `${path}.value`, state, issues, seen);
    return;
  }

  // $item / $index 由 Renderer 在列表上下文里解析；这里只确认形状。
  if ('$item' in record || '$index' in record) return;

  for (const [key, child] of Object.entries(record)) {
    walkValue(child, `${path}.${key}`, state, issues, seen);
  }
}
