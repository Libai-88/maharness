/**
 * 验收回放的目标矩阵。
 *
 * 一个 target = 一个「Provider 线路 + 模型」组合。目标只描述怎么连模型，
 * 不允许携带 maxCalls / timeoutMs / checks / acceptance 之类验收参数：
 * 验收只能来自任务包，否则不同模型就会跑在不同的判分标准上。
 */
import { readFileSync } from 'node:fs';

export interface EvalTarget {
  /** 报告里的稳定比较键，必须唯一。 */
  id: string;
  label: string;
  provider: string;
  baseUrl: string;
  apiKey: string;
  model: string;
  protocol?: string;
  inputPrice?: number;
  outputPrice?: number;
}

/** 报告里可公开的目标信息；apiKey 永远不出现在报告中。 */
export interface PublicTarget {
  id: string;
  label: string;
  provider: string;
  model: string;
  baseUrlHost: string;
  protocol: string;
}

const TARGET_KEYS = new Set([
  'id',
  'label',
  'provider',
  'baseUrl',
  'model',
  'protocol',
  'apiKey',
  'apiKeyEnv',
  'inputPrice',
  'outputPrice',
]);

/** 这些字段一旦出现在 target 上，就说明有人想按模型放宽验收。 */
const ACCEPTANCE_OVERRIDE_KEYS = new Set([
  'maxCalls',
  'timeoutMs',
  'timeout',
  'requestTimeoutMs',
  'providerTimeoutMs',
  'checks',
  'check',
  'acceptance',
  'acceptanceCriteria',
  'repeat',
  'rounds',
  'judge',
  'thresholds',
]);

export interface TargetFile {
  schemaVersion: 1;
  targets: unknown[];
}

function fail(message: string): never {
  throw new Error(`[targets] ${message}`);
}

function objectOf(value: unknown, where: string): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) fail(`${where} 必须是对象`);
  return value as Record<string, unknown>;
}

function textOf(value: unknown, where: string): string {
  if (typeof value !== 'string' || !value.trim()) fail(`${where} 必须是非空字符串`);
  return value.trim();
}

function positiveNumber(value: unknown, where: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) fail(`${where} 必须是非负数`);
  return value;
}

function validateHttpUrl(raw: string, where: string): string {
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    fail(`${where} 不是合法 URL`);
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') fail(`${where} 只允许 http/https`);
  return raw.replace(/\/+$/, '');
}

function resolveApiKey(raw: Record<string, unknown>, env: NodeJS.ProcessEnv, where: string): string {
  const direct = raw.apiKey;
  const envName = raw.apiKeyEnv;
  if (direct !== undefined && envName !== undefined) fail(`${where} 不能同时设置 apiKey 与 apiKeyEnv`);
  if (direct !== undefined) return textOf(direct, `${where}.apiKey`);
  if (envName === undefined) fail(`${where} 必须提供 apiKeyEnv（推荐）或 apiKey`);
  const name = textOf(envName, `${where}.apiKeyEnv`);
  const value = env[name];
  if (!value) fail(`${where}.apiKeyEnv 指向的环境变量 ${name} 未设置`);
  return value;
}

/** 严格解析目标文件；错误信息只报“缺哪个环境变量”，绝不回显密钥。 */
export function parseTargets(value: unknown, env: NodeJS.ProcessEnv = process.env): EvalTarget[] {
  const root = objectOf(value, 'targets 文件');
  if (root.schemaVersion !== 1) fail(`不支持的 schemaVersion ${String(root.schemaVersion)}`);
  if (!Array.isArray(root.targets) || root.targets.length === 0) fail('targets 必须是非空数组');
  const ids = new Set<string>();
  const routes = new Set<string>();
  const result: EvalTarget[] = [];
  for (const [index, rawTarget] of root.targets.entries()) {
    const where = `targets[${index}]`;
    const raw = objectOf(rawTarget, where);
    for (const key of Object.keys(raw)) {
      if (ACCEPTANCE_OVERRIDE_KEYS.has(key)) {
        fail(`${where}.${key} 不允许出现：验收预算/判据只能来自任务包，不能按模型或 Provider 覆盖`);
      }
      if (!TARGET_KEYS.has(key)) fail(`${where}.${key} 是未知字段；目标矩阵只描述连接信息`);
    }
    const id = textOf(raw.id, `${where}.id`);
    if (!/^[A-Za-z0-9._:-]+$/.test(id)) fail(`${where}.id 只能包含字母、数字、点、下划线、冒号和连字符`);
    if (ids.has(id)) fail(`target id 重复: ${id}`);
    ids.add(id);
    const provider = textOf(raw.provider, `${where}.provider`);
    const model = textOf(raw.model, `${where}.model`);
    const route = `${provider}\0${model}\0${String(raw.baseUrl)}`;
    if (routes.has(route)) fail(`${where} 与已有 target 的 provider/model/baseUrl 完全相同`);
    routes.add(route);
    const baseUrl = validateHttpUrl(textOf(raw.baseUrl, `${where}.baseUrl`), `${where}.baseUrl`);
    const protocol = raw.protocol === undefined ? 'openai' : textOf(raw.protocol, `${where}.protocol`);
    const inputPrice = raw.inputPrice === undefined ? undefined : positiveNumber(raw.inputPrice, `${where}.inputPrice`);
    const outputPrice = raw.outputPrice === undefined ? undefined : positiveNumber(raw.outputPrice, `${where}.outputPrice`);
    result.push({
      id,
      label: raw.label === undefined ? id : textOf(raw.label, `${where}.label`),
      provider,
      baseUrl,
      apiKey: resolveApiKey(raw, env, where),
      model,
      protocol,
      ...(inputPrice === undefined ? {} : { inputPrice }),
      ...(outputPrice === undefined ? {} : { outputPrice }),
    });
  }
  return result;
}

export function loadTargetsFile(path: string, env: NodeJS.ProcessEnv = process.env): EvalTarget[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(path, 'utf8')) as unknown;
  } catch (error) {
    fail(`读取 ${path} 失败：${error instanceof Error ? error.message : String(error)}`);
  }
  return parseTargets(parsed, env);
}

/** 兼容旧 CLI：同一线路多个模型，生成稳定的 target id。 */
export function targetsFromLegacyEnv(input: {
  baseUrl: string;
  apiKey: string;
  models: string[];
  provider?: string;
  protocol?: string;
}): EvalTarget[] {
  const provider = input.provider?.trim() || 'eval-loop';
  return input.models.map((model) => ({
    id: `${provider}:${model}`,
    label: model,
    provider,
    baseUrl: input.baseUrl,
    apiKey: input.apiKey,
    model,
    protocol: input.protocol ?? 'openai',
  }));
}

export function publicTarget(target: EvalTarget): PublicTarget {
  return {
    id: target.id,
    label: target.label,
    provider: target.provider,
    model: target.model,
    baseUrlHost: new URL(target.baseUrl).host,
    protocol: target.protocol ?? 'openai',
  };
}
