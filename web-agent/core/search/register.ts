/**
 * search 插件工具声明与注册（web_search / web_fetch / web_crawl / research_verify）。
 * 工具对象内联在 ctx.register({ kind: 'tool', tool: {...} }) 中，保持 kernel 契约扫描
 * （contentTrust / timeoutMs / sideEffect / outputSchema）可见；执行内核在 tools.ts。
 */
import type { PluginContext, ToolContext } from '../../kernel/plugin-api';
import {
  runResearchVerify,
  runWebCrawl,
  runWebFetch,
  runWebSearch,
  type SearchToolDeps,
  type WebCrawlArgs,
  type WebFetchArgs,
  type WebSearchArgs,
} from './tools';

function registerWebSearchTool(ctx: PluginContext, deps: SearchToolDeps): void {
  ctx.register({
    kind: 'tool',
    tool: {
      version: '2.0.0',
      permissions: ['workspace.read'],
      name: 'web_search',
      usage: 'web_search {"query":"关键词","max_results":5}',
      risk: 'low',
      costHint: 'medium',
      sideEffect: 'read',
      contentTrust: 'untrusted',
      limits: '外部搜索服务；结果可能不完整；默认同域最多 2 条并做近似去重与质量评分',
      output: '{query, source, count, results: [{title, url, snippet, domain, score}], cacheHit?}',
      outputSchema: {
        type: 'object',
        required: ['query', 'source', 'count', 'results'],
        properties: { query: { type: 'string' }, source: { type: 'string' }, count: { type: 'integer' }, results: { type: 'array' } },
      },
      description:
        '联网搜索（SearXNG / Tavily / DuckDuckGo）：多参数规范化去重、trigram 近似转载合并、质量分与域名多样性重排。支持 cache_mode（default/refresh/only）与 cache_ttl（秒）。',
      parameters: {
        type: 'object',
        properties: {
          query: { type: 'string', description: '搜索关键词（准确、简洁）' },
          max_results: { type: 'number', description: '返回条数（1-10，默认 5）' },
          max_per_domain: { type: 'number', description: '同一域名最多保留条数（1-5，默认 2）' },
          cache_mode: {
            type: 'string',
            enum: ['default', 'refresh', 'only'],
            description: '缓存策略：默认读缓存；refresh 强制回源更新；only 仅查本地缓存',
          },
          cache_ttl: { type: 'number', description: '缓存有效期秒数（0-86400，默认 600）' },
        },
        required: ['query'],
      },
      handler: (args: WebSearchArgs, tctx: ToolContext) => runWebSearch(args, tctx, deps),
    },
  });
}

function registerWebFetchTool(ctx: PluginContext, deps: SearchToolDeps): void {
  ctx.register({
    kind: 'tool',
    tool: {
      version: '2.0.0',
      permissions: ['workspace.read'],
      name: 'web_fetch',
      usage: 'web_fetch {"url":"https://example.com"}',
      risk: 'medium',
      costHint: 'medium',
      timeoutMs: 60_000,
      sideEffect: 'read',
      contentTrust: 'untrusted',
      limits: '仅 http/https；单页 ≤5MB；正文默认截断 8000 字符；按域名礼貌限速；拒绝内网地址（remote 模式 SSRF）',
      output: '{url, title, contentType, text, totalChars, truncated}',
      outputSchema: {
        type: 'object',
        required: ['url', 'contentType', 'text', 'totalChars', 'truncated'],
        properties: {
          url: { type: 'string' },
          finalUrl: { type: 'string' },
          contentType: { type: 'string' },
          title: { type: 'string' },
          text: { type: 'string' },
          totalChars: { type: 'integer' },
          truncated: { type: 'boolean' },
          redirected: { type: 'integer' },
        },
      },
      description:
        '抓取指定 URL 的正文（HTML 自动转纯文本或轻量 Markdown，保留标题/链接/列表/代码块）。用于读文档、issue、博客正文——web_search 只给摘要，需要全文时用本工具。',
      parameters: {
        type: 'object',
        properties: {
          url: { type: 'string', description: '完整 URL（http/https）' },
          format: { type: 'string', description: 'text（默认）| markdown | html（原样，谨慎）' },
          maxChars: { type: 'number', description: '返回正文上限（默认 8000，最大 40000）' },
          cache_mode: { type: 'string', enum: ['default', 'refresh', 'only'], description: '缓存策略：default/refresh/only' },
          cache_ttl: { type: 'number', description: '缓存有效期秒数（默认 600）' },
        },
        required: ['url'],
      },
      handler: (args: WebFetchArgs, tctx: ToolContext) => runWebFetch(args, tctx, deps),
    },
  });
}

function registerWebCrawlTool(ctx: PluginContext, deps: SearchToolDeps): void {
  ctx.register({
    kind: 'tool',
    tool: {
      version: '2.0.0',
      permissions: ['workspace.read'],
      name: 'web_crawl',
      risk: 'medium',
      costHint: 'medium',
      timeoutMs: 120_000,
      sideEffect: 'read',
      contentTrust: 'untrusted',
      limits: '1-5 个 http/https URL；每页 ≤5MB；单次总正文 ≤32000 字符；默认 3 并发并按域名限速；拒绝内网地址',
      output:
        '{count, failed, totalChars, pages: [{url, finalUrl, title, text, totalChars, truncated, error?}], citations: [{index, title, url}]}',
      outputSchema: {
        type: 'object',
        required: ['count', 'failed', 'totalChars', 'pages', 'citations'],
        properties: {
          count: { type: 'integer' },
          failed: { type: 'integer' },
          totalChars: { type: 'integer' },
          pages: { type: 'array' },
          citations: { type: 'array' },
        },
      },
      description: '并发抓取多个网页并统一清洗为正文（带站点级限速与缓存），用于一次收集多篇资料、对比来源和建立引用。',
      parameters: {
        type: 'object',
        properties: {
          urls: { type: 'array', items: { type: 'string' }, minItems: 1, maxItems: 5, description: '要抓取的 http/https URL（1-5 个）' },
          maxChars: { type: 'integer', minimum: 500, maximum: 12000, description: '单页正文上限（默认 6000；总预算会进一步均分）' },
          format: { type: 'string', enum: ['text', 'markdown'], description: '正文格式，默认 markdown' },
          cache_mode: { type: 'string', enum: ['default', 'refresh', 'only'], description: '缓存策略：default/refresh/only' },
          cache_ttl: { type: 'number', description: '缓存有效期秒数（默认 600）' },
        },
        required: ['urls'],
      },
      handler: (args: WebCrawlArgs, tctx: ToolContext) => runWebCrawl(args, tctx, deps),
    },
  });
}

function registerResearchVerifyTool(ctx: PluginContext, deps: SearchToolDeps): void {
  ctx.register({
    kind: 'tool',
    tool: {
      version: '2.0.0',
      permissions: ['workspace.read'],
      name: 'research_verify',
      usage: 'research_verify {"claim":"要核验的事实命题"}',
      risk: 'low',
      costHint: 'medium',
      timeoutMs: 120_000,
      sideEffect: 'read',
      contentTrust: 'untrusted',
      limits: '多查询变体 + 跨独立域名抓取核验（2-6 源）；确定性启发式证据抽取，verdict 需人工复核 evidence',
      output: '{claim, verdict, consensusScore, independentDomains, supportRatio, sources, citations}',
      outputSchema: {
        type: 'object',
        required: ['claim', 'verdict', 'consensusScore', 'sources', 'citations'],
        properties: {
          claim: { type: 'string' },
          verdict: { type: 'string' },
          consensusScore: { type: 'integer' },
          sources: { type: 'array' },
          citations: { type: 'array' },
          summary: { type: 'string' },
        },
      },
      description:
        '多源事实核验（对标 Perplexica 多源交叉验证）：针对给定命题自动生成查询变体，抓取多个独立域名正文，抽取证据原句并判定支持/反驳立场，计算 corroborated/contested/insufficient 结论与一致性评分。',
      parameters: {
        type: 'object',
        properties: {
          claim: { type: 'string', description: '需要核验的事实陈述（一句话明确命题）' },
          maxSources: { type: 'integer', minimum: 2, maximum: 6, description: '最多核验的独立来源域名数（默认 4）' },
        },
        required: ['claim'],
      },
      handler: (args: { claim?: string; maxSources?: number }, tctx: ToolContext) => runResearchVerify(args, tctx, deps),
    },
  });
}

export function registerSearchTools(ctx: PluginContext, deps: SearchToolDeps): void {
  registerWebSearchTool(ctx, deps);
  registerWebFetchTool(ctx, deps);
  registerWebCrawlTool(ctx, deps);
  registerResearchVerifyTool(ctx, deps);
}
