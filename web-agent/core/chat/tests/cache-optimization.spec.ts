import { describe, it, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { buildCachePlan, readCachePolicyConfig } from '../cache/policy';
import { builtinCacheProfile, resolveCacheProfile } from '../cache/profiles';
import { breakEvenReads, calculateCacheCost } from '../cache/pricing';
import { CacheEpochTracker, canonicalJson, computePrefixFingerprint, historicalAnchor, sortedTools } from '../cache/prefix';
import { accountModelCache } from '../cache/settle-accounting';
import {
  HINT_DISABLE_TTL_MS,
  applyHintDisables,
  clearDisabledHints,
  configureHintStore,
  degradeAnthropicHints,
  degradeOpenAIHints,
  disabledHintsFor,
  listDisabledHints,
  rememberDisabledHint,
} from '../cache/request-hints';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { normalizeLegacyUsage, normalizeUsageDetailed } from '../cache/usage';
import { openAIRequestBody } from '../openai-body';
import { buildBody, createStreamState, reduceEvent, usageChunks } from '../anthropic';
import { createProvider } from '../provider';
import { Cache } from '../../../kernel/cache';
import type { ChatCachePlan, LLMChunk, LLMMessage, ModelCapability, ProviderDef, ToolDef } from '../../../kernel/types';

const tool = (name: string): ToolDef =>
  ({
    name,
    description: `${name} tool`,
    parameters: { type: 'object', properties: {} },
    version: '1.0.0',
    permissions: [],
    sideEffect: 'read',
    outputSchema: {},
    handler: async () => ({ ok: true }),
  }) as ToolDef;

const cap: ModelCapability = {
  modelId: 'gpt-5.6',
  contextWindow: 128000,
  maxOutput: 8192,
  vision: true,
  tools: true,
  reasoning: true,
  enabled: true,
  source: 'builtin',
  priceIn: 1.25,
  priceOut: 10,
};

const user = (content: string): LLMMessage => ({ role: 'user', content });

describe('缓存画像/策略', () => {
  it('按协议、供应商、模型识别缓存画像', () => {
    assert.equal(builtinCacheProfile({ providerId: 'anth', protocol: 'anthropic', model: 'claude-sonnet-4-5' }).family, 'anthropic');
    assert.equal(builtinCacheProfile({ providerId: 'oai', protocol: 'openai', model: 'gpt-5.6' }).hints.gpt56Options, true);
    assert.equal(builtinCacheProfile({ providerId: 'oai', protocol: 'openai', model: 'gpt-4o' }).mechanism, 'automatic');
    assert.equal(builtinCacheProfile({ providerId: 'oai', protocol: 'openai', model: 'gpt-5.10' }).hints.gpt56Options, true);
    assert.equal(builtinCacheProfile({ providerId: 'ds', protocol: 'openai', model: 'deepseek-chat' }).family, 'deepseek');
    assert.equal(builtinCacheProfile({ providerId: 'x', protocol: 'openai', model: 'totally-unknown' }).pricing.confidence, 'unknown');
  });

  it('OpenAI 兼容中转上的 claude 不发 Anthropic 专用字段', () => {
    const p = builtinCacheProfile({ providerId: 'relay', protocol: 'openai', model: 'claude-sonnet-4-5' });
    assert.equal(p.mechanism, 'automatic');
    assert.deepEqual(p.hints, {});
  });

  it('模型画像覆盖与禁用提示生效', () => {
    const p = resolveCacheProfile({
      providerId: 'oai',
      protocol: 'openai',
      model: 'gpt-5.6',
      disabledHints: ['promptCacheKey'],
    });
    assert.equal(p.hints.promptCacheKey, undefined);
    assert.equal(p.hints.gpt56Options, true);
    const custom = resolveCacheProfile({
      providerId: 'oai',
      protocol: 'openai',
      model: 'gpt-5.6',
      cap: { ...cap, cacheReadMultiplier: 0.05, cacheMinPrefixTokens: 64 },
    });
    assert.equal(custom.pricing.readMultiplier, 0.05);
    assert.equal(custom.minPrefixTokens, 64);
  });

  it('配置读取只接受白名单枚举', () => {
    const cfg = readCachePolicyConfig((_k, fallback) => fallback);
    assert.equal(cfg.policy, 'auto');
    const parsed = readCachePolicyConfig((key) =>
      key === 'cache.l3' ? { policy: 'aggressive', longTtl: true, retention: true, maxWritePremiumUsd: 0.5 } : undefined,
    );
    assert.equal(parsed.policy, 'aggressive');
    assert.equal(parsed.longTtl, true);
    assert.equal(parsed.maxWritePremiumUsd, 0.5);
  });

  it('前缀低于最小可缓存长度时关闭显式缓存提示', () => {
    const { plan } = buildCachePlan({
      providerId: 'anth',
      protocol: 'anthropic',
      model: 'claude-sonnet-4-5',
      sessionKey: 's1',
      fingerprint: 'fp',
      estimatedRequestTokens: 100,
    });
    assert.equal(plan.anthropicMode, 'none');
    assert.equal(plan.gpt56Options, false);
  });

  it('Anthropic 默认顶层级缓存；auto 模式不带 GPT-5.6 长 TTL 选项', () => {
    const anth = buildCachePlan({
      providerId: 'anth',
      protocol: 'anthropic',
      model: 'claude-sonnet-4-5',
      sessionKey: 's1',
      fingerprint: 'fp',
      estimatedRequestTokens: 4000,
    }).plan;
    assert.equal(anth.anthropicMode, 'top-level');
    assert.equal(anth.ttl, '5m');
    assert.equal(anth.promptCacheKey, false);

    const gpt = buildCachePlan({
      providerId: 'oai',
      protocol: 'openai',
      model: 'gpt-5.6',
      sessionKey: 's1',
      fingerprint: 'fp',
      estimatedRequestTokens: 4000,
    }).plan;
    assert.equal(gpt.gpt56Options, true);
    assert.equal(gpt.ttl, '30m');
    assert.ok(gpt.routingKey?.startsWith('mh_'));
    assert.equal(gpt.promptCacheKey, true);
  });

  it('积极模式 + 长 TTL + 足够复用才升级长 TTL', () => {
    const base = {
      providerId: 'oai',
      protocol: 'openai',
      model: 'gpt-5.6',
      sessionKey: 's1',
      fingerprint: 'fp',
      estimatedRequestTokens: 4000,
      policy: { policy: 'aggressive' as const, longTtl: true },
    };
    const noReuse = buildCachePlan({ ...base, expectedReuse: 1, expectedIdleMs: 1000 }).plan;
    assert.equal(noReuse.ttl, '30m');
    const enough = buildCachePlan({ ...base, expectedReuse: 5, expectedIdleMs: 2_000_000 }).plan;
    assert.equal(enough.ttl, '12h');
    // 无会话复用预测时，aggressive + longTtl 视为用户显式授权（设置页开关真实生效）
    const opted = buildCachePlan(base).plan;
    assert.equal(opted.ttl, '12h');
  });

  it('写入溢价上限超限时先退到最便宜 TTL，仍超限则关闭写入提示', () => {
    const policy = { policy: 'aggressive' as const, longTtl: true, defaultTtl: '12h' as const, maxWritePremiumUsd: 0.001 };
    const gated = buildCachePlan({
      providerId: 'oai',
      protocol: 'openai',
      model: 'gpt-5.6',
      sessionKey: 's1',
      fingerprint: 'fp',
      estimatedRequestTokens: 500_000,
      inputPricePerMillion: 10,
      policy,
    }).plan;
    assert.equal(gated.gpt56Options, false);
    assert.equal(gated.anthropicMode, 'none');
  });

  it('关闭模式不发任何缓存提示', () => {
    const { plan } = buildCachePlan({
      providerId: 'oai',
      protocol: 'openai',
      model: 'gpt-5.6',
      sessionKey: 's1',
      fingerprint: 'fp',
      estimatedRequestTokens: 4000,
      policy: { policy: 'off' },
    });
    assert.deepEqual(plan.disabledHints, ['all']);
    assert.equal(plan.promptCacheKey, undefined);
  });

  it('GPT-5.6+ 显式模式仅由策略显式开启，默认不发 mode', () => {
    const base = {
      providerId: 'oai',
      protocol: 'openai',
      model: 'gpt-5.6',
      sessionKey: 's1',
      fingerprint: 'fp',
      estimatedRequestTokens: 4000,
    };
    assert.equal(buildCachePlan(base).plan.gpt56Explicit, false);
    const explicit = buildCachePlan({ ...base, policy: { policy: 'auto', gpt56Explicit: true } }).plan;
    assert.equal(explicit.gpt56Options, true);
    assert.equal(explicit.gpt56Explicit, true);
    const remembered = buildCachePlan({ ...base, policy: { policy: 'auto', gpt56Explicit: true }, disabledHints: ['gpt56Explicit'] }).plan;
    assert.equal(remembered.gpt56Explicit, false);
    assert.equal(remembered.gpt56Options, true);
  });
});

describe('缓存定价', () => {
  const provider = { prices: { in: 3, out: 15 } } as unknown as Pick<ProviderDef, 'prices' | 'models'>;
  const anth = builtinCacheProfile({ providerId: 'anth', protocol: 'anthropic', model: 'claude-sonnet-4-5' });

  it('写入 5m/1h 按各自倍率计费并计入写入溢价', () => {
    const cost = calculateCacheCost(
      provider,
      'claude-sonnet-4-5',
      {
        input: 1_000_000,
        output: 0,
        cacheRead: 400_000,
        uncachedInput: 200_000,
        cacheWriteTotal: 400_000,
        cacheWriteByTtl: { '5m': 300_000, '1h': 100_000 },
      },
      anth,
    );
    // uncached 0.6 + read 0.12 + write(0.3*3*1.25 + 0.1*3*2=1.725) = 2.445；baseline=3
    assert.ok(Math.abs(cost.actualCost - 2.445) < 1e-9);
    assert.ok(Math.abs(cost.baselineCost - 3) < 1e-9);
    assert.ok(Math.abs(cost.netSaved - 0.555) < 1e-9);
    assert.ok(Math.abs(cost.writePremium - 0.525) < 1e-9);
  });

  it('未知价格按 0 计价不编造，盈亏平衡公式正确', () => {
    const zero = calculateCacheCost(
      { prices: { in: 0, out: 0 } } as unknown as Pick<ProviderDef, 'prices' | 'models'>,
      'x',
      {
        input: 1000,
        output: 100,
        cacheRead: 500,
        uncachedInput: 500,
        cacheWriteTotal: 0,
      },
      anth,
    );
    assert.equal(zero.actualCost, 0);
    assert.equal(zero.netSaved, 0);
    assert.ok(Math.abs(breakEvenReads(0.1, 1.25) - 0.25 / 0.9) < 1e-12);
  });

  it('写入缺 TTL 明细时按 cachePlan.ttl 兜底计价并入账', () => {
    const cache = new Cache();
    const provider = {
      id: 'anth',
      name: 'Anthropic',
      protocol: 'anthropic',
      baseUrl: 'http://127.0.0.1',
      prices: { in: 3, out: 15 },
    } as unknown as ProviderDef;
    const meta = accountModelCache({
      kernel: { cache } as unknown as Parameters<typeof accountModelCache>[0]['kernel'],
      activeProvider: provider,
      activeModel: 'claude-sonnet-4-5',
      tIn: 1_000_000,
      tOut: 0,
      usage: { input: 1_000_000, output: 0, missInput: 1_000_000, cacheWrite: 400_000, cacheFeedback: 'reported' },
      cachePlan: { anthropicMode: 'explicit', ttl: '1h' },
    });
    // uncached 0.6M*3=1.8，1h 写入 0.4M*3*2=2.4，总 4.2；baseline 3 → 写入溢价 1.2
    assert.ok(meta);
    assert.ok(Math.abs(meta.writePremium - 1.2) < 1e-9);
    assert.ok(Math.abs(meta.actualCost - 4.2) < 1e-9);
    assert.deepEqual(cache.stats().byProvider?.[0]?.writeByTtl, { '1h': 400_000 });
  });
});

describe('前缀指纹与缓存代', () => {
  it('canonicalJson 对键排序稳定，工具按名称排序', () => {
    assert.equal(canonicalJson({ b: 1, a: { d: 2, c: 3 } }), '{"a":{"c":3,"d":2},"b":1}');
    assert.deepEqual(
      sortedTools([tool('z'), tool('a')]).map((t) => t.name),
      ['a', 'z'],
    );
  });

  it('工具/system/锚点任一变化都改变指纹；provider 路由变化识别为切换', () => {
    const base = { providerId: 'p', model: 'm', system: 'sys', tools: [tool('a'), tool('b')], anchor: 'user:hi' };
    const fp1 = computePrefixFingerprint(base);
    const fp2 = computePrefixFingerprint({ ...base, tools: [tool('a')] });
    assert.notEqual(fp1, fp2);
    assert.equal(computePrefixFingerprint({ ...base, tools: [tool('b'), tool('a')] }), fp1);

    const tracker = new CacheEpochTracker(10);
    const first = tracker.observe({ sessionKey: 's', routeKey: 'model:a', fingerprint: fp1 });
    assert.equal(first.changeReason, 'initial');
    const same = tracker.observe({ sessionKey: 's', routeKey: 'model:a', fingerprint: fp1 });
    assert.equal(same.changed, false);
    const prefix = tracker.observe({ sessionKey: 's', routeKey: 'model:a', fingerprint: fp2 });
    assert.equal(prefix.changeReason, 'prefix-change');
    const route = tracker.observe({ sessionKey: 's', routeKey: 'model:b', fingerprint: fp2 });
    assert.equal(route.changeReason, 'model-switch');

    const realRoute = new CacheEpochTracker(10);
    realRoute.observe({ sessionKey: 's', routeKey: 'p1|m1', fingerprint: fp1 });
    const sameProvider = realRoute.observe({ sessionKey: 's', routeKey: 'p1|m2', fingerprint: fp1 });
    assert.equal(sameProvider.changeReason, 'model-switch');
    const otherProvider = realRoute.observe({ sessionKey: 's', routeKey: 'p2|m2', fingerprint: fp1 });
    assert.equal(otherProvider.changeReason, 'provider-switch');

    // 容量按 LRU 淘汰：s1 被访问后保留，最久未用的 s2 被淘汰
    const lru = new CacheEpochTracker(2);
    lru.observe({ sessionKey: 's1', routeKey: 'p|m', fingerprint: fp1 });
    lru.observe({ sessionKey: 's2', routeKey: 'p|m', fingerprint: fp1 });
    lru.observe({ sessionKey: 's1', routeKey: 'p|m', fingerprint: fp1 });
    lru.observe({ sessionKey: 's3', routeKey: 'p|m', fingerprint: fp1 });
    assert.equal(lru.observe({ sessionKey: 's1', routeKey: 'p|m', fingerprint: fp1 }).changed, false);
    assert.equal(lru.observe({ sessionKey: 's2', routeKey: 'p|m', fingerprint: fp1 }).changeReason, 'initial');
  });

  it('压缩锚点纳入首个真实用户前的上下文消息，上下文更新会改变指纹', () => {
    const ctx = (content: string): LLMMessage =>
      ({
        role: 'user',
        content,
        context: { id: 'mem', source: 'memory', scope: 'run', trust: 'reference', retention: 'required' },
      }) as LLMMessage;
    const real: LLMMessage = {
      role: 'user',
      content: 'hi',
      context: { id: 'u', source: 'user', scope: 'history', trust: 'user', retention: 'summarize' },
    };
    const a = historicalAnchor([ctx('记忆 A'), real]);
    const b = historicalAnchor([ctx('记忆 B'), real]);
    assert.notEqual(a, b);
    assert.ok(a.includes('记忆 A'));
    assert.ok(a.endsWith('user:hi'));
  });
});

describe('usage 方言归一化', () => {
  it('区分无反馈与真实 0 命中', () => {
    const absent = normalizeUsageDetailed({ prompt_tokens: 100, completion_tokens: 5 });
    assert.equal(absent.cacheFeedback, 'absent');
    assert.equal(absent.input, 100);
    const zeroHit = normalizeUsageDetailed({ prompt_tokens: 100, completion_tokens: 5, prompt_tokens_details: { cached_tokens: 0 } });
    assert.equal(zeroHit.cacheFeedback, 'reported');
    assert.equal(zeroHit.cacheRead, 0);
    assert.equal(zeroHit.cachedInput, 0);
  });

  it('DeepSeek / Gemini / OpenAI 写入明细 / 自定义路径', () => {
    const ds = normalizeUsageDetailed({
      prompt_tokens: 100,
      completion_tokens: 5,
      prompt_cache_hit_tokens: 80,
      prompt_cache_miss_tokens: 20,
    });
    assert.equal(ds.cacheRead, 80);
    assert.equal(ds.uncachedInput, 20);
    assert.equal(ds.cacheDialect, 'deepseek');
    const gem = normalizeUsageDetailed({ usageMetadata: { promptTokenCount: 100, candidatesTokenCount: 5, cachedContentTokenCount: 60 } });
    assert.equal(gem.cacheRead, 60);
    assert.equal(gem.cacheFeedback, 'reported');
    const oai = normalizeUsageDetailed({
      prompt_tokens: 100,
      completion_tokens: 5,
      prompt_tokens_details: {
        cached_tokens: 10,
        cache_write_tokens: 30,
        cache_write_tokens_details: { ttl_30m_tokens: 20, ttl_12h_tokens: 10 },
      },
    });
    assert.deepEqual(oai.cacheWriteByTtl, { '30m': 20, '12h': 10 });
    assert.equal(oai.uncachedInput, 60);
    const custom = normalizeUsageDetailed(
      { prompt_tokens: 100, completion_tokens: 5, vendor_cache_hits: 42 },
      { customPaths: ['usage.vendor_cache_hits'] },
    );
    assert.equal(custom.cacheRead, 42);
    assert.equal(custom.cacheDialect, 'custom');

    // JSON Pointer（RFC 6901）与自定义路径优先于内置启发式；拒绝原型链段
    const pointer = normalizeUsageDetailed(
      {
        prompt_tokens: 100,
        completion_tokens: 5,
        prompt_tokens_details: { cached_tokens: 0 },
        gw_cache: { read_hits: 40, write_tokens: 20 },
      },
      { customPaths: ['/usage/gw_cache/read_hits', '/usage/gw_cache/write_tokens'] },
    );
    assert.equal(pointer.cacheRead, 40);
    assert.equal(pointer.cacheWriteTotal, 20);
    assert.equal(pointer.uncachedInput, 40);
    assert.equal(pointer.cacheFeedback, 'reported');
    assert.equal(pointer.cacheDialect, 'custom');
    const pointerWithDialect = normalizeUsageDetailed(
      { prompt_tokens: 100, completion_tokens: 5, gw_cache: { read: 30 } },
      { customPaths: ['/usage/gw_cache/read'], dialect: 'Gateway_X' },
    );
    assert.equal(pointerWithDialect.cacheRead, 30);
    assert.equal(pointerWithDialect.cacheDialect, 'gateway_x');
    const escaped = normalizeUsageDetailed(
      { prompt_tokens: 10, completion_tokens: 2, 'a/b': { 'c~d': 7 } },
      { customPaths: ['/usage/a~1b/c~0d'] },
    );
    assert.equal(escaped.cacheRead, 7);
    const blocked = normalizeUsageDetailed(
      { prompt_tokens: 10, completion_tokens: 2, prompt_tokens_details: { cached_tokens: 4 } },
      { customPaths: ['/usage/__proto__/polluted'] },
    );
    assert.equal(blocked.cacheRead, 4);
    assert.equal(blocked.cacheDialect, 'openai');

    // prompt_tokens_details 存在但无缓存字段时，不能遮蔽后面的真实明细；写入缺 TTL 明细不硬编码 30m
    const masked = normalizeUsageDetailed({
      prompt_tokens: 100,
      completion_tokens: 5,
      prompt_tokens_details: {},
      input_tokens_details: { cached_tokens: 70, cache_write_tokens: 10 },
    });
    assert.equal(masked.cacheRead, 70);
    assert.equal(masked.cacheWrite, 10);
    assert.equal(masked.cacheWriteByTtl, undefined);
    assert.equal(masked.cacheFeedback, 'reported');
  });

  it('旧包装保持旧字段形状', () => {
    assert.deepEqual(normalizeLegacyUsage({ prompt_tokens: 100, completion_tokens: 5, prompt_tokens_details: { cached_tokens: 40 } }), {
      input: 100,
      output: 5,
      cachedInput: 40,
      missInput: 60,
      cacheWrite: undefined,
    });
  });
});

describe('请求侧缓存字段与降级', () => {
  it('OpenAI 请求：无 plan 保持旧形状；有 plan 发 key/选项并排序工具、末轮 tool_choice none', () => {
    const messages = [{ role: 'system' as const, content: 'sys' }, user('hi')];
    const plain = openAIRequestBody(messages, { model: 'gpt-5.6', tools: [tool('z'), tool('a')] }, cap);
    assert.equal(plain.prompt_cache_key, undefined);
    assert.equal(plain.prompt_cache_options, undefined);
    assert.deepEqual(
      (plain.tools as { function: { name: string } }[]).map((t) => t.function.name),
      ['a', 'z'],
    );

    const plan: ChatCachePlan = {
      routingKey: 'mh_abc',
      promptCacheKey: true,
      gpt56Options: true,
      ttl: '30m',
      retention: '24h',
      anthropicMode: 'none',
    };
    const cached = openAIRequestBody(messages, { model: 'gpt-5.6', tools: [tool('a')], cachePlan: plan, toolChoice: 'none' }, cap);
    assert.equal(cached.prompt_cache_key, 'mh_abc');
    assert.equal(cached.prompt_cache_retention, '24h');
    assert.deepEqual(cached.prompt_cache_options, { ttl: '30m' });
    const explicitBody = openAIRequestBody(
      messages,
      { model: 'gpt-5.6', tools: [tool('a')], cachePlan: { ...plan, gpt56Explicit: true } },
      cap,
    );
    assert.deepEqual(explicitBody.prompt_cache_options, { ttl: '30m', mode: 'explicit' });
    assert.equal(cached.tool_choice, 'none');
  });

  it('Anthropic 请求：顶层级/显式断点/tool_choice none 与写入明细', () => {
    const tools = [tool('z'), tool('a')];
    const top = buildBody('claude-sonnet-4-5', [{ role: 'system', content: 's' }, user('hi')], {
      tools,
      toolChoice: 'none',
      cachePlan: { anthropicMode: 'top-level', ttl: '1h' },
    });
    assert.deepEqual(top.cache_control, { type: 'ephemeral', ttl: '1h' });
    assert.deepEqual(top.tool_choice, { type: 'none' });
    assert.deepEqual(
      (top.tools ?? []).map((t) => t.name),
      ['a', 'z'],
    );

    const explicit = buildBody('claude-sonnet-4-5', [user('hi')], {
      tools,
      cachePlan: { anthropicMode: 'explicit', ttl: '5m', breakpoints: 2 },
    });
    assert.equal(explicit.cache_control, undefined);
    assert.ok(explicit.tools?.[explicit.tools.length - 1]?.cache_control);
    const lastMsg = explicit.messages[explicit.messages.length - 1] as { content: { cache_control?: unknown }[] };
    assert.ok(lastMsg.content[lastMsg.content.length - 1].cache_control);

    // 默认最多 4 个断点：system 一并转换并挂 marker；限制为 2 时 system 保持原样
    const explicitWithSystem = buildBody('claude-sonnet-4-5', [{ role: 'system', content: 'sys' }, user('hi')], {
      tools,
      cachePlan: { anthropicMode: 'explicit', ttl: '5m', breakpoints: 4 },
    });
    assert.ok(Array.isArray(explicitWithSystem.system));
    const systemBlocks = explicitWithSystem.system as { type: string; text: string; cache_control?: unknown }[];
    assert.equal(systemBlocks[0].text, 'sys');
    assert.ok(systemBlocks[0].cache_control);
    const limited = buildBody('claude-sonnet-4-5', [{ role: 'system', content: 'sys' }, user('hi')], {
      tools,
      cachePlan: { anthropicMode: 'explicit', ttl: '5m', breakpoints: 2 },
    });
    assert.equal(limited.system, 'sys');

    const st = createStreamState();
    reduceEvent(
      {
        type: 'message_start',
        message: {
          usage: {
            input_tokens: 10,
            cache_read_input_tokens: 40,
            cache_creation: { ephemeral_5m_input_tokens: 20, ephemeral_1h_input_tokens: 30 },
          },
        },
      },
      st,
    );
    st.outputReported = true;
    st.usage.output = 5;
    const usage = usageChunks(st);
    assert.equal(usage.input, 100);
    assert.equal(usage.cacheWrite, 50);
    assert.deepEqual(usage.cacheWriteByTtl, { '5m': 20, '1h': 30 });
    assert.equal(usage.cacheFeedback, 'reported');
  });

  it('400 降级纯函数逐级剥离字段并记忆', () => {
    const plan: ChatCachePlan = { promptCacheKey: true, gpt56Options: true, retention: '24h', routingKey: 'k', anthropicMode: 'none' };
    const one = degradeOpenAIHints(plan, 'Unknown field prompt_cache_key');
    assert.equal(one?.promptCacheKey, false);
    assert.equal(one?.gpt56Options, true);
    assert.equal(degradeOpenAIHints(plan, '400 invalid messages'), null);
    const generic = degradeOpenAIHints(plan, 'unrecognized request argument: prompt_cache_options');
    assert.equal(generic?.gpt56Options, false);
    assert.equal(generic?.promptCacheKey, true);
    const vague = degradeOpenAIHints(plan, 'unknown prompt_cache parameter');
    assert.equal(vague?.promptCacheKey, false);
    assert.equal(vague?.gpt56Options, false);

    // fixture：无密钥回归真实网关对 prompt_cache_options.mode 的典型 400 响应
    const explicitPlan: ChatCachePlan = {
      promptCacheKey: true,
      gpt56Options: true,
      gpt56Explicit: true,
      ttl: '30m',
      routingKey: 'k',
      anthropicMode: 'none',
    };
    const fixture = readFileSync(new URL('./fixtures/gpt56-explicit-rejected.json', import.meta.url), 'utf8');
    const downgraded = degradeOpenAIHints(explicitPlan, fixture);
    assert.equal(downgraded?.gpt56Explicit, false);
    assert.equal(downgraded?.gpt56Options, true);
    assert.equal(downgraded?.promptCacheKey, true);
    assert.ok(downgraded?.disabledHints?.includes('gpt56Explicit'));
    const fallbackBody = openAIRequestBody([user('hi')], { model: 'gpt-5.6', cachePlan: downgraded }, cap);
    assert.deepEqual(fallbackBody.prompt_cache_options, { ttl: '30m' });
    const dropped = degradeOpenAIHints(downgraded ?? undefined, 'Unknown field prompt_cache_options');
    assert.equal(dropped?.gpt56Options, false);
    assert.ok(dropped?.disabledHints?.includes('gpt56Options'));

    clearDisabledHints('p-explicit', 'm');
    rememberDisabledHint('p-explicit', 'm', 'gpt56Explicit');
    const appliedExplicit = applyHintDisables(explicitPlan, 'p-explicit', 'm');
    assert.equal(appliedExplicit.gpt56Explicit, false);
    assert.equal(appliedExplicit.gpt56Options, true);
    clearDisabledHints('p-explicit', 'm');

    const anth = degradeAnthropicHints({ anthropicMode: 'top-level' }, 'cache_control: extra inputs are not permitted');
    assert.equal(anth?.anthropicMode, 'explicit');
    const step2 = degradeAnthropicHints(anth ?? undefined, 'cache_control unsupported');
    assert.equal(step2?.anthropicMode, 'none');
    assert.equal(step2 && degradeAnthropicHints(step2, 'cache_control unsupported'), null);

    clearDisabledHints('p-hints', 'm');
    rememberDisabledHint('p-hints', 'm', 'promptCacheKey');
    const applied = applyHintDisables(plan, 'p-hints', 'm');
    assert.equal(applied.promptCacheKey, false);
    assert.deepEqual(disabledHintsFor('p-hints', 'm'), ['promptCacheKey']);
    clearDisabledHints('p-hints', 'm');
    rememberDisabledHint('p-hints', 'm', 'promptCacheKey', 1000);
    assert.deepEqual(disabledHintsFor('p-hints', 'm', 1000 + HINT_DISABLE_TTL_MS - 1), ['promptCacheKey']);
    assert.deepEqual(disabledHintsFor('p-hints', 'm', 1000 + HINT_DISABLE_TTL_MS), []);
    clearDisabledHints('p-hints', 'm');
  });

  it('400 降级记忆写入持久化文件，重启后可恢复且过期自动失效', () => {
    const dir = mkdtempSync(join(tmpdir(), 'mh-cache-hints-'));
    const file = join(dir, 'cache-hints.json');
    try {
      configureHintStore(file);
      disabledHintsFor('p-store', 'm');
      rememberDisabledHint('p-store', 'm', 'promptCacheKey', 1000);
      rememberDisabledHint('p-store', 'm', 'retention', 1000);
      assert.deepEqual(disabledHintsFor('p-store', 'm', 1001), ['promptCacheKey', 'retention']);

      // 模拟重启：清空内存后重新指向同一文件。
      configureHintStore(file);
      assert.deepEqual(disabledHintsFor('p-store', 'm', 1001), ['promptCacheKey', 'retention']);
      assert.deepEqual(disabledHintsFor('p-store', 'm', 1000 + HINT_DISABLE_TTL_MS), []);

      configureHintStore(undefined);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('降级记忆清单可观测、可按路由清除并自动过滤过期项', () => {
    configureHintStore(undefined);
    clearDisabledHints();
    const base = Date.now();
    rememberDisabledHint('p-list-a', 'm1', 'promptCacheKey', base);
    rememberDisabledHint('p-list-a', 'm1', 'retention', base);
    rememberDisabledHint('p-list-b', 'm2', 'gpt56Explicit', base + 10);
    const listed = listDisabledHints(base + 1);
    assert.equal(listed.length, 2);
    const a = listed.find((route) => route.providerId === 'p-list-a');
    assert.equal(a?.model, 'm1');
    assert.deepEqual(a?.hints, ['promptCacheKey', 'retention']);
    assert.equal(a?.expiresInMs, HINT_DISABLE_TTL_MS - 1);
    clearDisabledHints('p-list-b', 'm2');
    assert.deepEqual(
      listDisabledHints(base + 1).map((route) => route.providerId),
      ['p-list-a'],
    );
    rememberDisabledHint('p-list-b', 'm2', 'gpt56Explicit', base + 10);
    const expired = listDisabledHints(base + HINT_DISABLE_TTL_MS + 5);
    assert.deepEqual(
      expired.map((route) => route.providerId),
      ['p-list-b'],
    );
    clearDisabledHints();
    assert.deepEqual(listDisabledHints(base + 1), []);
  });
});

describe('L3 账本与真实 0 命中', () => {
  it('reported 0 命中进入分母，absent 只记无反馈；byProvider 累计净省', () => {
    const cache = new Cache();
    cache.recordProviderCacheHit(0, 100, {
      providerId: 'p1',
      modelId: 'm1',
      feedback: 'reported',
      inputTokens: 100,
      savedCostUsd: 0,
      netSavedUsd: 0,
    });
    cache.recordProviderCacheHit(0, 0, { providerId: 'p1', modelId: 'm1', feedback: 'absent' });
    cache.recordProviderCacheHit(60, 40, {
      providerId: 'p1',
      modelId: 'm1',
      feedback: 'reported',
      inputTokens: 100,
      cacheWrite: 20,
      cacheWriteByTtl: { '5m': 20 },
      savedCostUsd: 0.00018,
      writePremiumUsd: 0.00001,
      netSavedUsd: 0.00017,
      actualCostUsd: 0.00002,
      baselineCostUsd: 0.0002,
    });
    const stats = cache.stats();
    assert.equal(stats.l3ReportedRequests, 2);
    assert.equal(stats.l3AbsentRequests, 1);
    assert.equal(stats.l3RealTokens, 60);
    assert.equal(stats.l3RealMissTokens, 140);
    assert.equal(stats.l3InputTokens, 200);
    assert.equal(stats.l3CacheWriteTokens, 20);
    assert.equal(stats.savedCost, 0.00018);
    const row = stats.byProvider?.[0];
    assert.equal(row?.providerId, 'p1');
    assert.equal(row?.reportedRequests, 2);
    assert.equal(row?.absentRequests, 1);
    assert.equal(row?.readTokens, 60);
    assert.equal(row?.writeTokens, 20);
    assert.deepEqual(row?.writeByTtl, { '5m': 20 });
    assert.ok(Math.abs((row?.netSavedUsd ?? 0) - 0.00017) < 1e-12);
  });
});

let server: Server | undefined;
let lastBody: Record<string, unknown> = {};
let failFirst = false;
after(async () => {
  await new Promise<void>((resolve) => (server ? server.close(() => resolve()) : resolve()));
});

async function startRelay(): Promise<string> {
  const srv = createServer((req, res) => {
    let raw = '';
    req.on('data', (d: Buffer) => (raw += d.toString('utf8')));
    req.on('end', () => {
      lastBody = raw ? (JSON.parse(raw) as Record<string, unknown>) : {};
      if (failFirst) {
        failFirst = false;
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end('{"error":{"message":"unknown field cache_control"}}');
        return;
      }
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      res.write('data: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"ok"}}\n\n');
      res.write('data: {"type":"message_start","message":{"usage":{"input_tokens":5,"cache_read_input_tokens":0}}}\n\n');
      res.write('data: {"type":"message_delta","usage":{"output_tokens":2}}\n\n');
      res.write('data: {"type":"message_stop"}\n\n');
      res.end();
    });
  });
  server = srv;
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
  return `http://127.0.0.1:${(srv.address() as AddressInfo).port}`;
}

describe('Provider 缓存提示与 400 自动降级', () => {
  it('Anthropic 顶层 cache_control 被 400 拒绝后自动改显式断点重试并记住', async () => {
    const base = await startRelay();
    failFirst = true;
    const provider = createProvider({ id: 'anth-fallback', baseUrl: base, apiKey: 'k', model: 'claude-sonnet-4-5', protocol: 'anthropic' });
    const chunks: LLMChunk[] = [];
    const plan: ChatCachePlan = { anthropicMode: 'top-level', ttl: '5m' };
    for await (const c of provider.chat([user('hi')], { model: 'claude-sonnet-4-5', cachePlan: plan })) chunks.push(c);
    assert.equal(chunks.filter((c) => c.type === 'delta').length, 1);
    assert.equal(lastBody.cache_control, undefined, '降级后的请求不应再带顶层 cache_control');
    const messages = lastBody.messages as { content: { cache_control?: unknown }[] }[];
    assert.ok(messages[0].content.at(-1)?.cache_control, '降级后应改在末条消息末块加显式断点');
    assert.deepEqual(disabledHintsFor('anth-fallback', 'claude-sonnet-4-5'), ['anthropicTopLevel']);
    clearDisabledHints('anth-fallback', 'claude-sonnet-4-5');
  });
});
