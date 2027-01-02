/**
 * core/chat/tool-schema-compat.ts —— 面向全供应商的工具声明/消息/流式名称适配（纯函数，零网络）。
 *
 * 解决三类「换模型就变笨」的协议摩擦：
 *  1. 工具名含点号/斜杠或超过 64 字符：按供应商上限稳定截断并反向映射，模型看到的名字与执行层原名互不干扰；
 *  2. 工具 JSON Schema 用了第三方模型（Gemini/Ollama/旧网关）不认的关键字：按画像清洗或降级；
 *  3. 历史消息里的工具调用名与本次声明的暴露名不一致：请求前同步重写，避免上下文校验 400。
 */
import { createHash } from 'node:crypto';
import type { CompatSchemaMode, ResolvedCompatProfile } from '../../contracts/compat-profile';
import type { LLMChunk, LLMMessage, ToolDef } from '../../kernel/plugin-api';

export interface AdaptedToolset {
  tools: ToolDef[];
  exposedToOriginal: Map<string, string>;
  originalToExposed: Map<string, string>;
}

const DROPPED_KEYS = new Set([
  '$schema',
  '$id',
  '$comment',
  '$defs',
  'definitions',
  '$ref',
  'additionalProperties',
  'strict',
  'default',
  'examples',
  'title',
  'const',
  'contentEncoding',
  'contentMediaType',
  'dependentRequired',
  'dependencies',
  'if',
  'then',
  'else',
  'not',
  'propertyNames',
  'patternProperties',
  'uniqueItems',
  'contains',
  'minProperties',
  'maxProperties',
  'multipleOf',
]);
const PORTABLE_DROPPED = new Set(['pattern', 'format']);
const SCALAR_KEYS = [
  'minimum',
  'maximum',
  'exclusiveMinimum',
  'exclusiveMaximum',
  'minLength',
  'maxLength',
  'minItems',
  'maxItems',
] as const;

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function pickScalarKeys(src: Record<string, unknown>, out: Record<string, unknown>): void {
  for (const key of SCALAR_KEYS) if (typeof src[key] === 'number') out[key] = src[key];
}

function normalizeEnum(src: Record<string, unknown>, out: Record<string, unknown>, mode: CompatSchemaMode): void {
  if (!Array.isArray(src.enum)) return;
  const values = src.enum.slice(0, 64);
  const onlyStrings = values.every((item) => typeof item === 'string');
  if (!onlyStrings && mode !== 'full') return;
  if (values.length) out.enum = values;
}

function normalizeType(src: Record<string, unknown>, out: Record<string, unknown>): string | undefined {
  const raw = src.type;
  if (typeof raw === 'string') {
    out.type = raw;
    return raw;
  }
  if (!Array.isArray(raw)) return undefined;
  const types = raw.filter((item): item is string => typeof item === 'string');
  if (types.includes('null')) out.nullable = true;
  const nonNull = types.filter((item) => item !== 'null');
  if (nonNull.length === 1) out.type = nonNull[0];
  else if (nonNull.length > 1) out.type = nonNull[0];
  return typeof out.type === 'string' ? out.type : undefined;
}

function collapseAlternatives(src: Record<string, unknown>): unknown {
  for (const key of ['anyOf', 'oneOf'] as const) {
    const list = src[key];
    if (!Array.isArray(list)) continue;
    const usable = list.filter((item) => isPlainObject(item) && item.type !== 'null');
    if (usable.length === 1) return usable[0];
    if (usable.length > 1) {
      const first = usable[0] as Record<string, unknown>;
      if (first.type === 'object') return first;
      return first;
    }
  }
  return undefined;
}

function sanitizeProperties(src: Record<string, unknown>, mode: CompatSchemaMode, depth: number): Record<string, unknown> {
  const props = isPlainObject(src.properties) ? src.properties : {};
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(props).slice(0, 128)) {
    if (isPlainObject(value)) out[key] = sanitizeSchemaNode(value, mode, depth + 1);
  }
  return out;
}

function sanitizeObjectBody(src: Record<string, unknown>, out: Record<string, unknown>, mode: CompatSchemaMode, depth: number): void {
  if (out.type === 'object' || isPlainObject(src.properties)) {
    out.type = 'object';
    out.properties = sanitizeProperties(src, mode, depth);
    if (Array.isArray(src.required)) {
      const required = [...new Set(src.required.map(String))].filter((key) => Object.hasOwn(out.properties as object, key));
      if (required.length) out.required = required;
    }
  }
  if (isPlainObject(src.items)) out.items = sanitizeSchemaNode(src.items, mode, depth + 1);
  else if (Array.isArray(src.items) && isPlainObject(src.items[0])) out.items = sanitizeSchemaNode(src.items[0], mode, depth + 1);
}

function sanitizeFullNode(src: Record<string, unknown>, mode: CompatSchemaMode, depth: number): Record<string, unknown> {
  const out: Record<string, unknown> = { ...src };
  for (const key of DROPPED_KEYS) delete out[key];
  if (isPlainObject(src.properties)) out.properties = sanitizeProperties(src, mode, depth);
  if (isPlainObject(src.items)) out.items = sanitizeSchemaNode(src.items, mode, depth + 1);
  return out;
}

function copyPortableFields(src: Record<string, unknown>, out: Record<string, unknown>, mode: CompatSchemaMode): Record<string, unknown> {
  let node: Record<string, unknown> = src;
  const alt = collapseAlternatives(src);
  if (isPlainObject(alt)) node = { ...src, ...alt, description: src.description ?? alt.description };
  if (typeof node.type === 'string') out.type = node.type;
  else if (isPlainObject(node.properties)) out.type = 'object';
  else normalizeType(node, out);
  pickScalarKeys(node, out);
  if (src.nullable === true) out.nullable = true;
  normalizeEnum(node, out, mode);
  if (mode === 'portable' && typeof node.pattern === 'string') out.pattern = node.pattern;
  if (mode === 'portable' && typeof node.format === 'string') out.format = node.format;
  return node;
}

function sanitizeSchemaNode(src: unknown, mode: CompatSchemaMode, depth: number): Record<string, unknown> {
  if (!isPlainObject(src) || depth > 12) return { type: 'string' };
  if (mode === 'full') return sanitizeFullNode(src, mode, depth);
  const out: Record<string, unknown> = {};
  if (typeof src.description === 'string' && src.description) out.description = src.description;
  const node = copyPortableFields(src, out, mode);
  sanitizeObjectBody(node, out, mode, depth);
  if (mode === 'minimal') for (const key of PORTABLE_DROPPED) delete out[key];
  return out;
}

/** 清洗单个工具参数 schema：确保根是 object，去掉第三方协议不认的关键字。 */
export function sanitizeToolSchema(schema: unknown, mode: CompatSchemaMode = 'portable'): Record<string, unknown> {
  if (!isPlainObject(schema)) return { type: 'object', properties: {} };
  const cleaned = sanitizeSchemaNode(schema, mode, 0);
  if (cleaned.type !== 'object') return { type: 'object', properties: {} };
  if (!isPlainObject(cleaned.properties)) cleaned.properties = {};
  return cleaned;
}

function truncateDescription(text: string, max: number): string {
  const value = String(text ?? '').trim();
  if (value.length <= max) return value;
  const cut = value.slice(0, Math.max(1, max - 1));
  const boundary = Math.max(cut.lastIndexOf('；'), cut.lastIndexOf('。'), cut.lastIndexOf('\n'));
  if (boundary > max * 0.6) return `${cut.slice(0, boundary)}…`;
  return `${cut}…`;
}

function hashSuffix(name: string): string {
  return createHash('sha1').update(name).digest('hex').slice(0, 8);
}

function baseExposedName(name: string, maxLength: number): string {
  let clean = String(name ?? '')
    .trim()
    .replace(/[^A-Za-z0-9_-]/g, '_')
    .replace(/_+/g, '_');
  if (!clean) clean = 'tool';
  if (!/^[A-Za-z_]/.test(clean)) clean = `_${clean}`;
  if (clean.length <= maxLength) return clean;
  const suffix = `_${hashSuffix(clean)}`;
  return `${clean.slice(0, Math.max(1, maxLength - suffix.length))}${suffix}`;
}

function uniqueName(base: string, used: Set<string>, maxLength: number): string {
  if (!used.has(base)) return base;
  for (let n = 2; n < 1000; n++) {
    const suffix = `_${n}`;
    const candidate = `${base.slice(0, Math.max(1, maxLength - suffix.length))}${suffix}`;
    if (!used.has(candidate)) return candidate;
  }
  return `${base.slice(0, Math.max(1, maxLength - 10))}_${hashSuffix(`${base}${used.size}`)}`;
}

/** 为一次模型请求适配工具声明：名称稳定映射 + schema 清洗 + 描述截断。 */
export function adaptToolsForCompat(tools: ToolDef[] | undefined, compat: ResolvedCompatProfile): AdaptedToolset {
  const exposedToOriginal = new Map<string, string>();
  const originalToExposed = new Map<string, string>();
  const used = new Set<string>();
  const adapted: ToolDef[] = [];
  for (const original of tools ?? []) {
    const mapped =
      originalToExposed.get(original.name) ??
      uniqueName(baseExposedName(original.name, compat.toolNameMaxLength), used, compat.toolNameMaxLength);
    used.add(mapped);
    exposedToOriginal.set(mapped, original.name);
    originalToExposed.set(original.name, mapped);
    adapted.push({
      ...original,
      name: mapped,
      description: truncateDescription(original.description, compat.toolDescriptionMaxLength),
      parameters: sanitizeToolSchema(original.parameters, compat.schemaMode),
    });
  }
  return { tools: adapted, exposedToOriginal, originalToExposed };
}

/** 请求前同步历史 assistant 工具调用名，保持与本次工具声明一致。 */
export function adaptMessagesForCompat(messages: LLMMessage[], originalToExposed: Map<string, string>): LLMMessage[] {
  if (originalToExposed.size === 0) return messages;
  let changed = false;
  const out = messages.map((message) => {
    if (!message.tool_calls?.length) return message;
    let callsChanged = false;
    const calls = message.tool_calls.map((call) => {
      const mapped = originalToExposed.get(call.function?.name ?? '');
      if (!mapped || mapped === call.function.name) return call;
      callsChanged = true;
      return { ...call, function: { ...call.function, name: mapped } };
    });
    if (!callsChanged) return message;
    changed = true;
    return { ...message, tool_calls: calls };
  });
  return changed ? out : messages;
}

/** 流式/非流式返回的暴露工具名 → 执行层原始工具名。 */
export async function* restoreToolCallNames(
  source: AsyncIterable<LLMChunk>,
  exposedToOriginal: Map<string, string>,
): AsyncIterable<LLMChunk> {
  for await (const chunk of source) {
    if (chunk.type !== 'tool_call') {
      yield chunk;
      continue;
    }
    const original = exposedToOriginal.get(chunk.toolCall.function.name);
    if (!original || original === chunk.toolCall.function.name) {
      yield chunk;
      continue;
    }
    yield { ...chunk, toolCall: { ...chunk.toolCall, function: { ...chunk.toolCall.function, name: original } } };
  }
}

const FIELD_PATTERNS: readonly [string, RegExp][] = [
  ['stream_options', /stream_options|include_usage/i],
  ['reasoning_effort', /reasoning_effort|reasoning effort|unsupported.*reasoning|reasoning.*not supported/i],
  ['response_format', /response_format|response format|json_schema|json schema|json_object|response mime/i],
  ['tool_choice', /tool_choice|tool choice/i],
  ['parallel_tool_calls', /parallel_tool_calls|parallel tool/i],
  ['temperature', /temperature/i],
  ['prompt_cache_key', /prompt_cache_key/i],
  ['prompt_cache_retention', /prompt_cache_retention/i],
  ['prompt_cache_options', /prompt_cache_options/i],
  ['store', /\bstore\b/],
  ['metadata', /\bmetadata\b/],
  ['service_tier', /service_tier/i],
];

/** 从 400/422 错误文本里找出请求体中可安全去掉的可选字段（供统一降级重试）。 */
export function pickRejectedBodyField(body: Record<string, unknown>, errorText: string): string | null {
  for (const [field, pattern] of FIELD_PATTERNS) {
    if (!Object.hasOwn(body, field) || body[field] === undefined) continue;
    if (pattern.test(errorText)) return field;
  }
  return null;
}
