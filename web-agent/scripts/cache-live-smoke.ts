#!/usr/bin/env tsx
/**
 * scripts/cache-live-smoke.ts —— 真实供应商缓存 live smoke（P1-3）
 *
 * 用一条极小但足够长的固定前缀（约 2k tokens）向真实供应商连续发两次请求：
 *   1. 第一次允许写入缓存（或自动缓存预热）；
 *   2. 第二次应读到缓存，usage 归一化必须给出 cacheFeedback='reported' 且读/写命中 > 0；
 *   3. 若供应商因缓存提示返回 400，按 request-hints 的降级链自动剥离并重试，记录降级路径。
 *
 * 所有凭据只从环境变量读取，不读取仓库文件、不打印 Key：
 *   CACHE_SMOKE_OPENAI_KEY / BASE_URL / MODEL          （OpenAI 兼容）
 *   CACHE_SMOKE_ANTHROPIC_KEY / BASE_URL / MODEL        （Anthropic 原生）
 *   CACHE_SMOKE_DEEPSEEK_KEY / BASE_URL / MODEL         （DeepSeek 自动缓存）
 *   CACHE_SMOKE_GATEWAY_KEY / BASE_URL / MODEL / PROTOCOL(openai|anthropic)
 *   CACHE_SMOKE_GATEWAY_USAGE_PATHS / CACHE_SMOKE_GATEWAY_USAGE_DIALECT（自定义 usage 映射）
 *   CACHE_SMOKE_EXPLICIT=1        对 GPT-5.6+ 额外启用 explicit 模式
 *   CACHE_SMOKE_REQUIRE_EXPLICIT=1 要求 explicit 不可被降级，否则判失败
 *   CACHE_SMOKE_ALLOW_NO_HIT=1    允许第二次调用无命中（仅验证请求被接受，不建议发布时开启）
 *
 * 用法：
 *   npm run smoke:cache
 *   npm run smoke:cache -- --strict          # 未配置任何目标直接失败（发布前清单用）
 *   npm run smoke:cache -- --only=openai,anthropic
 */
import { buildBody } from '../core/chat/anthropic';
import { buildCachePlan } from '../core/chat/cache/policy';
import { degradeAnthropicHints, degradeOpenAIHints } from '../core/chat/cache/request-hints';
import { normalizeUsageDetailed } from '../core/chat/cache/usage';
import type { ChatCachePlan, LLMMessage, ModelCapability } from '../kernel/plugin-api';
import { openAIRequestBody } from '../core/chat/openai-body';

type Protocol = 'openai' | 'anthropic';

interface SmokeTarget {
  name: string;
  protocol: Protocol;
  baseUrl: string;
  model: string;
  apiKey: string;
  usagePaths?: string[];
  usageDialect?: string;
  explicit?: boolean;
}

interface SmokeResult {
  target: string;
  protocol: Protocol;
  model: string;
  ok: boolean;
  first?: Record<string, unknown>;
  second?: Record<string, unknown>;
  /** 双 Run 场景：同一会话第二个 Run 的首请求（前缀共享、仅尾问变化） */
  run2First?: Record<string, unknown>;
  degraded: string[];
  error?: string;
}

const args = process.argv.slice(2);
const onlyArg = args.find((a) => a.startsWith('--only='));
const only = onlyArg ? onlyArg.slice('--only='.length).split(',').filter(Boolean) : null;
const strict = args.includes('--strict');
const allowNoHit = process.env.CACHE_SMOKE_ALLOW_NO_HIT === '1';
const requireExplicit = process.env.CACHE_SMOKE_REQUIRE_EXPLICIT === '1';
const explicitEnabled = process.env.CACHE_SMOKE_EXPLICIT === '1';

function env(name: string, fallback = ''): string {
  return (process.env[name] ?? fallback).trim().replace(/\/+$/, '');
}

function loadTargets(): SmokeTarget[] {
  const targets: SmokeTarget[] = [];
  const openaiKey = env('CACHE_SMOKE_OPENAI_KEY');
  if (openaiKey) {
    targets.push({
      name: 'openai',
      protocol: 'openai',
      baseUrl: env('CACHE_SMOKE_OPENAI_BASE_URL', 'https://api.openai.com/v1'),
      model: env('CACHE_SMOKE_OPENAI_MODEL', 'gpt-4o-mini'),
      apiKey: openaiKey,
      explicit: explicitEnabled,
    });
  }
  const anthropicKey = env('CACHE_SMOKE_ANTHROPIC_KEY');
  if (anthropicKey) {
    targets.push({
      name: 'anthropic',
      protocol: 'anthropic',
      baseUrl: env('CACHE_SMOKE_ANTHROPIC_BASE_URL', 'https://api.anthropic.com'),
      model: env('CACHE_SMOKE_ANTHROPIC_MODEL', 'claude-3-5-haiku-latest'),
      apiKey: anthropicKey,
    });
  }
  const deepseekKey = env('CACHE_SMOKE_DEEPSEEK_KEY');
  if (deepseekKey) {
    targets.push({
      name: 'deepseek',
      protocol: 'openai',
      baseUrl: env('CACHE_SMOKE_DEEPSEEK_BASE_URL', 'https://api.deepseek.com/v1'),
      model: env('CACHE_SMOKE_DEEPSEEK_MODEL', 'deepseek-chat'),
      apiKey: deepseekKey,
    });
  }
  const gatewayKey = env('CACHE_SMOKE_GATEWAY_KEY');
  const gatewayBase = env('CACHE_SMOKE_GATEWAY_BASE_URL');
  const gatewayModel = env('CACHE_SMOKE_GATEWAY_MODEL');
  if (gatewayKey && gatewayBase && gatewayModel) {
    const protocol = env('CACHE_SMOKE_GATEWAY_PROTOCOL', 'openai') === 'anthropic' ? 'anthropic' : 'openai';
    const paths = env('CACHE_SMOKE_GATEWAY_USAGE_PATHS');
    targets.push({
      name: 'gateway',
      protocol,
      baseUrl: gatewayBase,
      model: gatewayModel,
      apiKey: gatewayKey,
      usagePaths: paths
        ? paths
            .split(',')
            .map((p) => p.trim())
            .filter(Boolean)
        : undefined,
      usageDialect: env('CACHE_SMOKE_GATEWAY_USAGE_DIALECT') || undefined,
      explicit: protocol === 'openai' && explicitEnabled,
    });
  }
  return only ? targets.filter((t) => only.includes(t.name)) : targets;
}

const SMOKE_PREFIX = Array.from(
  { length: 70 },
  (_, i) => `第 ${i + 1} 条固定记录：缓存 smoke 的稳定前缀用于验证供应商前缀缓存是否生效，内容保持两次请求完全一致。`,
).join('\n');

function smokeCapability(model: string): ModelCapability {
  return {
    modelId: model,
    contextWindow: 128000,
    maxOutput: 1024,
    vision: true,
    tools: true,
    reasoning: /^(o[134]|gpt-5)/i.test(model),
    enabled: true,
    source: 'builtin',
    priceIn: 0,
    priceOut: 0,
  };
}

function buildRequest(
  target: SmokeTarget,
  plan: ChatCachePlan | undefined,
  userText: string,
): { url: string; headers: Record<string, string>; body: Record<string, unknown> } {
  const messages: LLMMessage[] = [
    { role: 'system', content: SMOKE_PREFIX },
    { role: 'user', content: userText },
  ];
  if (target.protocol === 'anthropic') {
    const raw = buildBody(target.model, messages, { maxTokens: 32, cachePlan: plan });
    const body = { ...raw, stream: false } as unknown as Record<string, unknown>;
    const base = target.baseUrl.endsWith('/v1') ? target.baseUrl : `${target.baseUrl}/v1`;
    return {
      url: `${base}/messages`,
      headers: {
        'content-type': 'application/json',
        'x-api-key': target.apiKey,
        'anthropic-version': '2023-06-01',
      },
      body,
    };
  }
  const cap = smokeCapability(target.model);
  const raw = openAIRequestBody(messages, { model: target.model, maxTokens: 32, cachePlan: plan }, cap);
  const body = { ...raw, stream: false } as Record<string, unknown>;
  delete body.stream_options;
  return {
    url: `${target.baseUrl}/chat/completions`,
    headers: {
      'content-type': 'application/json',
      authorization: `Bearer ${target.apiKey}`,
    },
    body,
  };
}

async function postJson(
  url: string,
  headers: Record<string, string>,
  body: Record<string, unknown>,
): Promise<{ status: number; text: string; json: Record<string, unknown> | null }> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 60_000);
  try {
    const response = await fetch(url, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
      signal: controller.signal,
    });
    const text = await response.text();
    let json: Record<string, unknown> | null = null;
    try {
      json = JSON.parse(text) as Record<string, unknown>;
    } catch {
      json = null;
    }
    return { status: response.status, text, json };
  } finally {
    clearTimeout(timer);
  }
}

function summarizeUsage(detailed: ReturnType<typeof normalizeUsageDetailed>): Record<string, unknown> {
  return {
    dialect: detailed.cacheDialect,
    feedback: detailed.cacheFeedback,
    input: detailed.input,
    cacheRead: detailed.cacheRead,
    cacheWrite: detailed.cacheWriteTotal,
  };
}

function makePlan(target: SmokeTarget): ChatCachePlan {
  return buildCachePlan({
    providerId: `smoke-${target.name}`,
    protocol: target.protocol,
    model: target.model,
    sessionKey: `smoke-${target.name}`,
    fingerprint: `cache-smoke-${target.protocol}`,
    estimatedRequestTokens: 2400,
    policy: {
      policy: 'aggressive',
      retention: target.protocol === 'anthropic',
      gpt56Explicit: Boolean(target.explicit),
    },
  }).plan;
}

function applyDegrade(target: SmokeTarget, plan: ChatCachePlan, errorText: string): { plan: ChatCachePlan; newly: string[] } | null {
  const before = new Set(plan.disabledHints ?? []);
  const next = target.protocol === 'anthropic' ? degradeAnthropicHints(plan, errorText) : degradeOpenAIHints(plan, errorText);
  if (!next) return null;
  const newly = (next.disabledHints ?? []).filter((h) => !before.has(h));
  return newly.length ? { plan: next, newly } : null;
}

function extractError(attempt: { status: number; text: string; json: Record<string, unknown> | null }): string {
  const error = attempt.json?.error;
  if (error && typeof error === 'object') {
    const record = error as Record<string, unknown>;
    return [record.message, record.code, record.type].filter(Boolean).join(' ');
  }
  return attempt.text.slice(0, 400);
}

interface SmokeAttempt {
  status: number;
  text: string;
  json: Record<string, unknown> | null;
  error?: string;
}

function failureResult(
  target: SmokeTarget,
  degraded: string[],
  error: string,
  first?: Record<string, unknown>,
  second?: Record<string, unknown>,
): SmokeResult {
  return {
    target: target.name,
    protocol: target.protocol,
    model: target.model,
    ok: false,
    degraded,
    error,
    ...(first ? { first } : {}),
    ...(second ? { second } : {}),
  };
}

async function callWithDegrade(
  target: SmokeTarget,
  initialPlan: ChatCachePlan,
  degraded: string[],
  userText: string,
): Promise<{ plan: ChatCachePlan; res: SmokeAttempt }> {
  let plan = initialPlan;
  for (let attempt = 0; attempt < 4; attempt += 1) {
    const req = buildRequest(target, plan, userText);
    const res = await postJson(req.url, req.headers, req.body);
    if (res.status >= 200 && res.status < 300) return { plan, res };
    if (res.status === 400 || res.status === 422) {
      const next = applyDegrade(target, plan, extractError(res));
      if (next) {
        for (const hint of next.newly) if (!degraded.includes(hint)) degraded.push(hint);
        plan = next.plan;
        continue;
      }
    }
    return { plan, res: { ...res, error: `HTTP ${res.status}: ${extractError(res)}` } };
  }
  return { plan, res: { status: 0, text: '', json: null, error: '缓存提示降级重试次数耗尽' } };
}

function evaluateAttempts(target: SmokeTarget, first: SmokeAttempt, second: SmokeAttempt, degraded: string[]): SmokeResult {
  const normalizeOptions = {
    ...(target.usageDialect ? { dialect: target.usageDialect } : {}),
    ...(target.usagePaths?.length ? { customPaths: target.usagePaths } : {}),
  };
  const firstUsage = normalizeUsageDetailed((first.json?.usage ?? {}) as Record<string, unknown>, normalizeOptions);
  const secondUsage = normalizeUsageDetailed((second.json?.usage ?? {}) as Record<string, unknown>, normalizeOptions);
  const firstSummary = summarizeUsage(firstUsage);
  const secondSummary = summarizeUsage(secondUsage);
  if (secondUsage.cacheFeedback !== 'reported') {
    return failureResult(target, degraded, '第二次响应的 usage 未包含可识别的缓存字段', firstSummary, secondSummary);
  }
  const hit = secondUsage.cacheRead > 0 || secondUsage.cacheWriteTotal > 0;
  if (!hit && !allowNoHit) {
    return failureResult(
      target,
      degraded,
      '两次请求后仍未读到缓存命中或写入；请检查前缀长度、供应商缓存门槛或 usage 映射',
      firstSummary,
      secondSummary,
    );
  }
  if (requireExplicit && target.explicit && degraded.includes('gpt56Explicit')) {
    return failureResult(
      target,
      degraded,
      '显式模式被供应商拒绝并降级，但 CACHE_SMOKE_REQUIRE_EXPLICIT=1 要求显式模式可用',
      firstSummary,
      secondSummary,
    );
  }
  return {
    target: target.name,
    protocol: target.protocol,
    model: target.model,
    ok: true,
    first: firstSummary,
    second: secondSummary,
    run2First: secondSummary,
    degraded,
  };
}

async function runTarget(target: SmokeTarget): Promise<SmokeResult> {
  const degraded: string[] = [];
  const initialPlan = makePlan(target);
  if (target.explicit && !initialPlan.gpt56Explicit && requireExplicit) {
    return failureResult(target, degraded, '请求的模型未命中 GPT-5.6+ 画像或未开启 gpt56Explicit，无法验证显式模式');
  }
  const first = await callWithDegrade(target, initialPlan, degraded, '只回复两个字：收到');
  if (first.res.error) return failureResult(target, degraded, first.res.error);
  // 同一会话第二个 Run 的首请求：稳定 system 前缀不变，仅尾部用户问题变化。
  const second = await callWithDegrade(target, first.plan, degraded, '只回复两个字：好的');
  if (second.res.error) return failureResult(target, degraded, second.res.error);
  return evaluateAttempts(target, first.res, second.res, degraded);
}

async function main(): Promise<void> {
  const targets = loadTargets();
  if (!targets.length) {
    console.log('未配置任何 CACHE_SMOKE_* 目标，跳过 live smoke。配置方式见 scripts/cache-live-smoke.ts 顶部说明。');
    if (strict) process.exit(1);
    return;
  }
  const results: SmokeResult[] = [];
  for (const target of targets) {
    try {
      results.push(await runTarget(target));
    } catch (error) {
      results.push({
        target: target.name,
        protocol: target.protocol,
        model: target.model,
        ok: false,
        degraded: [],
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }
  console.log(JSON.stringify({ results }, null, 2));
  if (results.some((r) => !r.ok)) process.exit(2);
}

void main();
