/**
 * core/chat/tool-args-normalize.ts —— 工具参数显式修复管线（仅包装层与语法层，绝不猜改业务语义）
 *
 * 修复边界：
 *  - 允许：剥 ```json 代码围栏、非法字符串转义（如 Windows 路径 `\Users` 单反斜杠、字符串内裸换行）、
 *    JSON5 子集（单引号字符串、尾随逗号）、顶层二次字符串化 JSON、按 schema 期望 object/array 类型的字段级二次字符串化解包。
 *  - 禁止：把字符串数字转数字、补 required 必填字段、猜测枚举值、把 string 类型字段里的 JSON 字符串解成对象。
 */
export interface ToolArgsRepairResult {
  ok: boolean;
  args: unknown;
  argsError: string | null;
  errorCode?: 'TOOL_ARGS_INVALID_JSON';
  repaired: string[];
}

const VALID_ESCAPES = new Set(['"', '\\', '/', 'b', 'f', 'n', 'r', 't', 'u']);

/** 提取 schema 摘要（字段名、类型、必填标记），供失败重试提示使用，长度有界。 */
export function summarizeToolSchema(schema?: Record<string, unknown>): string {
  if (!schema || typeof schema !== 'object') return 'object（未声明具体字段）';
  const props = (schema.properties ?? {}) as Record<string, Record<string, unknown>>;
  const required = new Set(Array.isArray(schema.required) ? schema.required.map(String) : []);
  const entries = Object.entries(props)
    .slice(0, 24)
    .map(([key, val]) => {
      const t = typeof val?.type === 'string' ? val.type : Array.isArray(val?.enum) ? 'enum' : 'any';
      return `${key}:${t}${required.has(key) ? '*' : ''}`;
    });
  const more = Object.keys(props).length > 24 ? ` 等${Object.keys(props).length}字段` : '';
  return `object{${entries.join(', ')}${more}}（*为必填）`;
}

/** 剥离 Markdown 代码围栏（```json ... ``` 或 ~~~ ... ~~~），非完整包裹时原样返回。 */
function stripCodeFence(input: string): string {
  const t = input.trim();
  const m = /^(?:```|~~~)(?:json|JSON|js)?[ \t]*\r?\n([\s\S]*?)\r?\n(?:```|~~~)$/.exec(t);
  return m ? m[1]!.trim() : t;
}

/** 修复双引号字符串内部的非法反斜杠转义与未转义裸换行（字符串外内容不动）。 */
function repairDoubleQuotedEscapes(text: string): string {
  let out = '';
  let inStr = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (!inStr) {
      out += ch;
      if (ch === '"') inStr = true;
      continue;
    }
    if (ch === '"') {
      out += ch;
      inStr = false;
      continue;
    }
    if (ch === '\n') {
      out += '\\n';
      continue;
    }
    if (ch === '\r') {
      out += '\\r';
      continue;
    }
    if (ch !== '\\') {
      out += ch;
      continue;
    }
    const next = text[i + 1];
    if (next === undefined) {
      out += '\\\\';
      continue;
    }
    if (next === 'u' && !/^[0-9a-fA-F]{4}$/.test(text.slice(i + 2, i + 6))) {
      out += '\\\\u';
      i++;
      continue;
    }
    if (VALID_ESCAPES.has(next)) {
      out += ch + next;
      i++;
    } else {
      out += '\\\\' + next;
      i++;
    }
  }
  return out;
}

function isTrailingComma(text: string, commaIdx: number): boolean {
  let j = commaIdx + 1;
  while (j < text.length && /\s/.test(text[j]!)) j++;
  return text[j] === '}' || text[j] === ']';
}

/** 处理双引号或单引号字符串内单个非闭合字符/转义序列；返回片段与额外消费字符数。 */
function encodeInsideString(text: string, i: number, quote: '"' | "'"): { piece: string; extra: number } {
  const ch = text[i]!;
  if (ch === '\n') return { piece: '\\n', extra: 0 };
  if (ch === '\r') return { piece: '\\r', extra: 0 };
  if (ch !== '\\') return { piece: quote === "'" && ch === '"' ? '\\"' : ch, extra: 0 };
  const next = text[i + 1];
  if (next === undefined) return { piece: '', extra: 1 };
  if (next === "'") return { piece: "'", extra: 1 };
  if (next === '"' || next === '\\') return { piece: next === '"' ? '\\"' : '\\\\', extra: 1 };
  if (VALID_ESCAPES.has(next)) return { piece: '\\' + next, extra: 1 };
  return { piece: '\\\\' + next, extra: 1 };
}

/** 将单引号字符串转为合法双引号字符串并去除 ,] / ,} 尾随逗号（JSON5 常用子集）。 */
function toJson5SubsetJson(text: string): string {
  let out = '';
  let quote: '"' | "'" | null = null;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (quote) {
      if (ch === quote) {
        out += '"';
        quote = null;
      } else {
        const r = encodeInsideString(text, i, quote);
        out += r.piece;
        i += r.extra;
      }
      continue;
    }
    if (ch === ',' && isTrailingComma(text, i)) continue;
    if (ch === "'") {
      quote = "'";
      out += '"';
      continue;
    }
    out += ch;
    if (ch === '"') quote = '"';
  }
  return out;
}

/** 从“这是参数：{...}”这类带前后缀文本里截取第一个括号配平的 JSON 对象（忽略字符串内括号）。 */
function extractFirstJsonObject(input: string): string {
  const start = input.indexOf('{');
  if (start < 0) return input;
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = start; i < input.length; i++) {
    const ch = input[i]!;
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') inString = true;
    else if (ch === '{') depth++;
    else if (ch === '}' && --depth === 0) return input.slice(start, i + 1);
  }
  return input;
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

interface Attempt {
  labels: string[];
  transform: (s: string) => string;
}

const ATTEMPTS: Attempt[] = [
  { labels: ['strip-code-fence'], transform: (s) => stripCodeFence(s) },
  { labels: ['fix-invalid-escape'], transform: (s) => repairDoubleQuotedEscapes(s) },
  { labels: ['json5-subset'], transform: (s) => toJson5SubsetJson(s) },
  { labels: ['strip-code-fence', 'fix-invalid-escape'], transform: (s) => repairDoubleQuotedEscapes(stripCodeFence(s)) },
  { labels: ['strip-code-fence', 'json5-subset'], transform: (s) => toJson5SubsetJson(stripCodeFence(s)) },
  { labels: ['fix-invalid-escape', 'json5-subset'], transform: (s) => toJson5SubsetJson(repairDoubleQuotedEscapes(s)) },
  {
    labels: ['strip-code-fence', 'fix-invalid-escape', 'json5-subset'],
    transform: (s) => toJson5SubsetJson(repairDoubleQuotedEscapes(stripCodeFence(s))),
  },
  { labels: ['extract-json-object'], transform: (s) => extractFirstJsonObject(s) },
  {
    labels: ['extract-json-object', 'fix-invalid-escape', 'json5-subset'],
    transform: (s) => toJson5SubsetJson(repairDoubleQuotedEscapes(extractFirstJsonObject(s))),
  },
];

function errorPosition(text: string, err: unknown): { position: number; line: number; column: number; v8Message: string } {
  const v8Message = (err instanceof Error ? err.message : String(err)).replace(/\s+/g, ' ').slice(0, 160);
  const m = /at position (\d+)(?:\s*\(line (\d+) column (\d+)\))?/i.exec(v8Message);
  const position = m ? Number(m[1]) : text.length;
  const before = text.slice(0, position).split('\n');
  const line = m?.[2] ? Number(m[2]) : before.length;
  const column = m?.[3] ? Number(m[3]) : (before[before.length - 1]?.length ?? 0) + 1;
  return { position, line, column, v8Message };
}

/** 若解析结果是二次字符串化的 JSON 对象/数组字符串，递归解开（最多 2 层，防无限递归）。 */
function unwrapRootIfDoubleEncoded(value: unknown, depth: number): { value: unknown; labels: string[] } | null {
  if (typeof value !== 'string' || depth >= 2) return null;
  const t = value.trim();
  if (!t.startsWith('{') && !t.startsWith('[')) return null;
  try {
    const inner = JSON.parse(t) as unknown;
    if (isPlainObject(inner) || Array.isArray(inner)) return { value: inner, labels: ['unwrap-stringified-root'] };
    return null;
  } catch {
    const r = repairToolArgsInternal(t, depth + 1);
    return r.ok ? { value: r.args, labels: ['unwrap-stringified-root', ...r.repaired] } : null;
  }
}

function finalizeParsed(parsed: unknown, labels: string[], depth: number): ToolArgsRepairResult {
  const unwrapped = unwrapRootIfDoubleEncoded(parsed, depth);
  if (unwrapped) return { ok: true, args: unwrapped.value, argsError: null, repaired: [...labels, ...unwrapped.labels] };
  if (!isPlainObject(parsed) && !Array.isArray(parsed)) {
    // 工具参数顶层通常应为对象；保留原值交由 schema 校验（参数管线只修包装不伪造 {} 掩盖类型错误）
    return { ok: true, args: parsed, argsError: null, repaired: labels };
  }
  return { ok: true, args: parsed, argsError: null, repaired: labels };
}

function repairToolArgsInternal(raw: string | undefined, depth: number): ToolArgsRepairResult {
  const text = (raw ?? '').trim();
  if (!text) return { ok: true, args: {}, argsError: null, repaired: [] };
  try {
    return finalizeParsed(JSON.parse(text), [], depth);
  } catch (firstErr) {
    for (const attempt of ATTEMPTS) {
      try {
        const transformed = attempt.transform(text);
        const parsed = JSON.parse(transformed) as unknown;
        return finalizeParsed(parsed, attempt.labels, depth);
      } catch {
        /* 尝试下一种包装层修复 */
      }
    }
    const loc = errorPosition(text, firstErr);
    return {
      ok: false,
      args: { _raw: raw ?? '' },
      argsError:
        `工具参数不是合法 JSON [TOOL_ARGS_INVALID_JSON]：出错位置 第${loc.line}行第${loc.column}列（offset ${loc.position}），` +
        `${loc.v8Message}。请仅重发标准 JSON 对象，勿用代码围栏/单引号/未转义反斜杠，保持业务参数值不变。`,
      errorCode: 'TOOL_ARGS_INVALID_JSON',
      repaired: [],
    };
  }
}

/** 解析并修复工具参数原始字符串（语法/编码包装层 + schema 类型门控字段解包）。 */
export function repairToolArgs(raw: string | undefined, schema?: Record<string, unknown>): ToolArgsRepairResult {
  const r = repairToolArgsInternal(raw, 0);
  if (!r.ok) return schema ? { ...r, argsError: `${r.argsError} 参数schema摘要：${summarizeToolSchema(schema)}` } : r;
  if (!schema) return r;
  const unwrapped = unwrapToolArgsBySchema(schema, r.args);
  return { ...r, args: unwrapped.value, repaired: [...r.repaired, ...unwrapped.repaired] };
}

function schemaExpectsKind(prop: Record<string, unknown>): 'object' | 'array' | null {
  if (prop.type === 'object') return 'object';
  if (prop.type === 'array') return 'array';
  for (const k of ['anyOf', 'oneOf'] as const) {
    const list = prop[k];
    if (Array.isArray(list)) {
      for (const item of list) {
        if (isPlainObject(item) && (item.type === 'object' || item.type === 'array')) return item.type;
      }
    }
  }
  return null;
}

function unwrapSingleField(
  prop: Record<string, unknown>,
  cur: unknown,
  path: string,
  depth: number,
): { value: unknown; changed: boolean; repaired: string[] } {
  const expected = schemaExpectsKind(prop);
  if (typeof cur === 'string' && expected) {
    const t = cur.trim();
    const shapeOk = expected === 'object' ? t.startsWith('{') : t.startsWith('[');
    if (!shapeOk) return { value: cur, changed: false, repaired: [] };
    const sub = repairToolArgsInternal(t, 0);
    const typeOk = sub.ok && (expected === 'object' ? isPlainObject(sub.args) : Array.isArray(sub.args));
    if (!typeOk) return { value: cur, changed: false, repaired: [] };
    const deep = unwrapToolArgsBySchema(prop, sub.args, path, depth + 1);
    const labels = sub.repaired.length ? sub.repaired.map((l) => `${path}:${l}`) : [path];
    return { value: deep.value, changed: true, repaired: [...labels, ...deep.repaired] };
  }
  if (isPlainObject(cur) && isPlainObject(prop.properties)) {
    const deep = unwrapToolArgsBySchema(prop, cur, path, depth + 1);
    return { value: deep.value, changed: deep.repaired.length > 0, repaired: deep.repaired };
  }
  return { value: cur, changed: false, repaired: [] };
}

/** 仅对 schema 声明为 object/array 的字段，将模型误传为字符串的 JSON 对象/数组解回对应类型。 */
export function unwrapToolArgsBySchema(
  schema: Record<string, unknown> | undefined,
  value: unknown,
  prefix = '',
  depth = 0,
): { value: unknown; repaired: string[] } {
  if (!schema || !isPlainObject(value) || depth > 4) return { value, repaired: [] };
  const props = schema.properties as Record<string, Record<string, unknown>> | undefined;
  if (!props || typeof props !== 'object') return { value, repaired: [] };
  let next: Record<string, unknown> | null = null;
  const repaired: string[] = [];
  for (const [key, prop] of Object.entries(props)) {
    if (!isPlainObject(prop) || !(key in value)) continue;
    const path = prefix ? `${prefix}.${key}` : key;
    const r = unwrapSingleField(prop, value[key], path, depth);
    if (r.changed) {
      next = next ?? { ...value };
      next[key] = r.value;
      repaired.push(...r.repaired);
    }
  }
  return { value: next ?? value, repaired };
}

/** 供 preflight 判断失败码使用：兼容旧文案并识别显式 TOOL_ARGS_INVALID_JSON。 */
export function toolArgsFailureCode(argsError: string, explicitCode?: string): string {
  if (explicitCode === 'TOOL_ARGS_INVALID_JSON' || argsError.includes('TOOL_ARGS_INVALID_JSON')) return 'TOOL_ARGS_INVALID_JSON';
  return argsError === '工具参数不是合法 JSON' ? 'TOOL_ARGS_JSON' : 'TOOL_ARGS_SCHEMA';
}
