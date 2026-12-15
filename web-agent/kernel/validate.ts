/** kernel/validate.ts —— 轻量 JSONSchema 子集校验器（零依赖；只覆盖 Agent 工具常用子集，超出视为不校验）。 */
import type { ToolDef } from './types';
export type ValidationIssue = string;
/** 校验值是否符合 schema；返回问题列表（空 = 通过） */
export function validateAgainstSchema(value: unknown, schema: Record<string, unknown>): ValidationIssue[] {
  return check(value, schema, '$');
}
export function validateToolArguments(tool: ToolDef, args: unknown): ValidationIssue[] {
  return validateAgainstSchema(args, tool.parameters);
}
/**
 * B6：未知 type fail-closed。schema 常由 LLM 现场生成，拼错不能静默跳过整棵子树。
 * 类型声明非法或与值不匹配时只返回该条问题（保持旧实现的短路语义）。
 */
type SchemaMap = Record<string, Record<string, unknown>>;
type BranchCheck = (value: unknown, schema: Record<string, unknown>, path: string, issues: ValidationIssue[]) => void;
function check(value: unknown, schema: Record<string, unknown>, path: string): ValidationIssue[] {
  const issues: ValidationIssue[] = [];
  checkScalarRules(value, schema, path, issues);
  checkCombinators(value, schema, path, issues);
  const typeIssue = declaredTypeIssue(value, schema, path);
  if (typeIssue) return [typeIssue];
  const type = schema.type;
  const typeName = Array.isArray(type) ? (type as string[]).find((t) => typeMatches(value, t)) : type;
  branchFor(value, type, typeName)?.(value, schema, path, issues);
  return issues;
}
/** B6：未知 type fail-closed；类型非法或与值不匹配时只返回该条问题（保持旧短路语义）。 */
function declaredTypeIssue(value: unknown, schema: Record<string, unknown>, path: string): ValidationIssue | undefined {
  const type = schema.type;
  if (type !== undefined && !isSupportedType(type)) {
    return `${path}: schema 的 type ${JSON.stringify(type)} 不在支持子集内（可能是拼写错误；支持：${SUPPORTED_TYPES.join(' / ')}）`;
  }
  if (type !== undefined && !typeMatches(value, type)) return `${path}: 期望 ${formatType(type)}，实际 ${describe(value)}`;
  return undefined;
}
/** 按显式 type（或未声明 type 时的实际值形态）选择分支校验器。 */
function branchFor(value: unknown, type: unknown, typeName: unknown): BranchCheck | undefined {
  if (typeName === 'object' || (type === undefined && value && typeof value === 'object' && !Array.isArray(value))) return checkObject;
  if (typeName === 'array' || (type === undefined && Array.isArray(value))) return checkArray;
  if (typeName === 'string' || (type === undefined && typeof value === 'string')) return checkString;
  if (typeName === 'number' || typeName === 'integer') return (v, s, p, i) => checkNumber(v, s, p, typeName, i);
  return undefined;
}
/** const / enum：与类型无关，先于类型分支累积。 */
function checkScalarRules(value: unknown, schema: Record<string, unknown>, path: string, issues: ValidationIssue[]): void {
  if ('const' in schema && !sameJsonValue(value, schema.const)) issues.push(`${path}: 值必须等于 ${JSON.stringify(schema.const)}`);
  if (Array.isArray(schema.enum) && !(schema.enum as unknown[]).some((item) => sameJsonValue(item, value))) {
    issues.push(`${path}: 值 ${JSON.stringify(value)} 不在允许枚举内`);
  }
}
/** allOf / anyOf / oneOf：逐分支递归校验并汇总。 */
function checkCombinators(value: unknown, schema: Record<string, unknown>, path: string, issues: ValidationIssue[]): void {
  for (const [keyword, mode] of [
    ['allOf', 'all'],
    ['anyOf', 'any'],
    ['oneOf', 'one'],
  ] as const) {
    const branches = schema[keyword];
    if (!Array.isArray(branches)) continue;
    const results = branches.map((branch) => {
      if (!branch || typeof branch !== 'object' || Array.isArray(branch)) return [`${path}: ${keyword} 分支必须是 schema`];
      return check(value, branch as Record<string, unknown>, path);
    });
    applyCombinator(keyword, mode, results, path, issues);
  }
}
function applyCombinator(keyword: string, mode: string, results: ValidationIssue[][], path: string, issues: ValidationIssue[]): void {
  const passed = results.filter((result) => result.length === 0).length;
  if (mode === 'all' && passed !== results.length) issues.push(`${path}: allOf 未全部通过`);
  if (mode === 'any' && passed === 0) issues.push(`${path}: anyOf 没有任何分支通过`);
  if (mode === 'one' && passed !== 1) issues.push(`${path}: oneOf 必须恰好一个分支通过（实际 ${passed}）`);
  if ((mode === 'any' || mode === 'one') && passed === 0) {
    for (const [index, result] of results.entries()) issues.push(...result.map((issue) => `${issue}（${keyword}[${index}]）`));
  }
}
function checkObjectShape(obj: Record<string, unknown>, schema: Record<string, unknown>, path: string, issues: ValidationIssue[]): void {
  const required = Array.isArray(schema.required) ? (schema.required as string[]) : [];
  for (const key of required) {
    if (!Object.hasOwn(obj, key) || obj[key] === undefined) issues.push(`${path}.${key}: 缺少必填字段`);
  }
  const propertyCount = Object.values(obj).filter((item) => item !== undefined).length;
  if (typeof schema.minProperties === 'number' && propertyCount < schema.minProperties) {
    issues.push(`${path}: 属性数 ${propertyCount} < minProperties ${schema.minProperties}`);
  }
  if (typeof schema.maxProperties === 'number' && propertyCount > schema.maxProperties) {
    issues.push(`${path}: 属性数 ${propertyCount} > maxProperties ${schema.maxProperties}`);
  }
}
function checkObject(value: unknown, schema: Record<string, unknown>, path: string, issues: ValidationIssue[]): void {
  if (value === null || Array.isArray(value)) return;
  const obj = value as Record<string, unknown>;
  checkObjectShape(obj, schema, path, issues);
  const props = (schema.properties ?? {}) as Record<string, Record<string, unknown>>;
  for (const [key, propSchema] of Object.entries(props)) {
    if (Object.hasOwn(obj, key) && obj[key] !== undefined) issues.push(...check(obj[key], propSchema, `${path}.${key}`));
  }
  const patterns = (schema.patternProperties ?? {}) as Record<string, Record<string, unknown>>;
  for (const [key, valueOfKey] of Object.entries(obj)) {
    if (valueOfKey === undefined || key in props) continue;
    if (applyPatternProperties(key, valueOfKey, patterns, path, issues)) continue;
    if (schema.additionalProperties === false) issues.push(`${path}.${key}: 不允许的额外属性`);
    else if (schema.additionalProperties && typeof schema.additionalProperties === 'object') {
      issues.push(...check(valueOfKey, schema.additionalProperties as Record<string, unknown>, `${path}.${key}`));
    }
  }
}
/** patternProperties 优先于 additionalProperties；返回是否被任一 pattern 接管。 */
function applyPatternProperties(key: string, value: unknown, patterns: SchemaMap, path: string, issues: ValidationIssue[]): boolean {
  let matched = false;
  for (const [pattern, patternSchema] of Object.entries(patterns)) {
    let re: RegExp;
    try {
      re = new RegExp(pattern);
    } catch {
      issues.push(`${path}: patternProperties 正则无效 ${pattern}`);
      continue;
    }
    if (!re.test(key)) continue;
    matched = true;
    issues.push(...check(value, patternSchema, `${path}.${key}`));
  }
  return matched;
}
function checkArray(value: unknown, schema: Record<string, unknown>, path: string, issues: ValidationIssue[]): void {
  if (!Array.isArray(value)) return;
  if (typeof schema.minItems === 'number' && value.length < schema.minItems) {
    issues.push(`${path}: 元素数 ${value.length} < minItems ${schema.minItems}`);
  }
  if (typeof schema.maxItems === 'number' && value.length > schema.maxItems) {
    issues.push(`${path}: 元素数 ${value.length} > maxItems ${schema.maxItems}`);
  }
  if (schema.uniqueItems === true) {
    for (let i = 0; i < value.length; i++) {
      for (let j = i + 1; j < value.length; j++) {
        if (sameJsonValue(value[i], value[j])) issues.push(`${path}[${j}]: 与 [${i}] 重复（uniqueItems）`);
      }
    }
  }
  const items = schema.items as Record<string, unknown> | undefined;
  if (items) for (const [index, item] of value.entries()) issues.push(...check(item, items, `${path}[${index}]`));
}
function checkString(value: unknown, schema: Record<string, unknown>, path: string, issues: ValidationIssue[]): void {
  if (typeof value !== 'string') return;
  if (typeof schema.minLength === 'number' && value.length < schema.minLength) {
    issues.push(`${path}: 长度 ${value.length} < minLength ${schema.minLength}`);
  }
  if (typeof schema.maxLength === 'number' && value.length > schema.maxLength) {
    issues.push(`${path}: 长度 ${value.length} > maxLength ${schema.maxLength}`);
  }
  if (typeof schema.pattern === 'string') {
    try {
      if (!new RegExp(schema.pattern).test(value)) issues.push(`${path}: 不匹配 pattern ${schema.pattern}`);
    } catch {
      issues.push(`${path}: schema 的 pattern 正则无效 ${schema.pattern}`);
    }
  }
}
function checkNumber(value: unknown, schema: Record<string, unknown>, path: string, typeName: unknown, issues: ValidationIssue[]): void {
  if (typeof value !== 'number') return;
  if (typeName === 'integer' && !Number.isInteger(value)) issues.push(`${path}: 期望整数，实际 ${value}`);
  if (typeof schema.minimum === 'number' && value < schema.minimum) issues.push(`${path}: ${value} < minimum ${schema.minimum}`);
  if (typeof schema.maximum === 'number' && value > schema.maximum) issues.push(`${path}: ${value} > maximum ${schema.maximum}`);
  if (typeof schema.exclusiveMinimum === 'number' && value <= schema.exclusiveMinimum) {
    issues.push(`${path}: ${value} <= exclusiveMinimum ${schema.exclusiveMinimum}`);
  }
  if (typeof schema.exclusiveMaximum === 'number' && value >= schema.exclusiveMaximum) {
    issues.push(`${path}: ${value} >= exclusiveMaximum ${schema.exclusiveMaximum}`);
  }
}
function sameJsonValue(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (typeof a !== typeof b || a === null || b === null) return false;
  if (typeof a !== 'object') return false;
  try {
    return JSON.stringify(a) === JSON.stringify(b);
  } catch {
    return false;
  }
}
/** 支持的类型子集（与文件头声明一致）。 */
const SUPPORTED_TYPES = ['object', 'array', 'string', 'number', 'integer', 'boolean', 'null'] as const;
function isSupportedType(type: unknown): boolean {
  if (typeof type === 'string') return (SUPPORTED_TYPES as readonly string[]).includes(type);
  if (Array.isArray(type))
    return type.length > 0 && type.every((t) => typeof t === 'string' && (SUPPORTED_TYPES as readonly string[]).includes(t));
  return false;
}
function formatType(type: unknown): string {
  return Array.isArray(type) ? type.join('|') : String(type);
}
function typeMatches(value: unknown, type: unknown): boolean {
  const one = (t: string): boolean => {
    switch (t) {
      case 'object':
        return value !== null && typeof value === 'object' && !Array.isArray(value);
      case 'array':
        return Array.isArray(value);
      case 'string':
        return typeof value === 'string';
      case 'number':
        return typeof value === 'number';
      case 'integer':
        return typeof value === 'number' && Number.isInteger(value);
      case 'boolean':
        return typeof value === 'boolean';
      case 'null':
        return value === null;
      default:
        return false;
    }
  };
  return Array.isArray(type) ? type.some((t) => one(String(t))) : one(String(type));
}
function describe(value: unknown): string {
  if (value === null) return 'null';
  if (Array.isArray(value)) return `array[${value.length}]`;
  return typeof value;
}
