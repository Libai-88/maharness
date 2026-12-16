/**
 * kernel/tool-usage.ts —— 工具的最小调用示例（usage）。
 *
 * 工具作者可显式写 usage；没写时用 parameters.required 自动生成一个最小 JSON 示例，
 * 让 manage_tools search 与参数校验错误都能直接告诉模型“怎么调”。
 */
import type { ToolDef } from './types';

type JsonMap = Record<string, unknown>;

function isRecord(value: unknown): value is JsonMap {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function sampleFor(key: string, prop: unknown): unknown {
  if (!isRecord(prop)) return '...';
  if (Array.isArray(prop.enum) && prop.enum.length > 0) return prop.enum[0];
  if ('const' in prop) return prop.const;
  const type = Array.isArray(prop.type) ? prop.type[0] : prop.type;
  if (type === 'array') return [];
  if (type === 'object') return {};
  if (type === 'integer' || type === 'number') return 1;
  if (type === 'boolean') return true;
  if (type === 'null') return null;
  if (/^url$|Url$/.test(key) || prop.format === 'uri') return 'https://example.com';
  return '...';
}

/** 由必填参数生成最小示例：`read_file {"path":"..."}`。 */
export function usageExample(tool: Pick<ToolDef, 'name' | 'parameters'>): string {
  const params = isRecord(tool.parameters) ? tool.parameters : {};
  const props = isRecord(params.properties) ? params.properties : {};
  const required = Array.isArray(params.required) ? params.required.filter((key): key is string => typeof key === 'string') : [];
  const example: JsonMap = {};
  for (const key of required) example[key] = sampleFor(key, props[key]);
  return `${tool.name} ${JSON.stringify(example)}`;
}

/** 优先用作者写的 usage，否则回退到必填参数示例。 */
export function usageOf(tool: Pick<ToolDef, 'name' | 'parameters' | 'usage'>): string {
  const custom = typeof tool.usage === 'string' ? tool.usage.trim() : '';
  return custom || usageExample(tool);
}
