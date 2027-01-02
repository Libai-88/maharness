/** 缓存模块全供应商适配：usage 方言、模型画像、422 提示降级（离线协议测试，无需真实模型）。 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { ChatCachePlan, ChatOptions } from '../../../kernel/plugin-api';
import { normalizeUsageDetailed } from '../cache/usage';
import { builtinCacheProfile } from '../cache/profiles';
import { postWithCacheRetry } from '../cache/provider-request';
import { degradeOpenAIHints } from '../cache/request-hints';
import { clearDisabledHints, disabledHintsFor } from '../cache/request-hints';

test('usage 方言：嵌套 usage、字符串数字、Gemini snake_case、Bedrock、Anthropic 混合账本不变量', () => {
  const nested = normalizeUsageDetailed({
    usage: { input_tokens: '200', output_tokens: '10', input_tokens_details: { cached_tokens: '150' } },
  });
  assert.equal(nested.cacheDialect, 'openai');
  assert.equal(nested.input, 200);
  assert.equal(nested.output, 10);
  assert.equal(nested.cacheRead, 150);
  assert.equal(nested.uncachedInput, 50);

  const gemini = normalizeUsageDetailed({
    usageMetadata: { promptTokenCount: '120', candidatesTokenCount: '30', cachedContentTokenCount: '80' },
  });
  assert.equal(gemini.cacheDialect, 'gemini');
  assert.equal(gemini.input, 120);
  assert.equal(gemini.output, 30);
  assert.equal(gemini.cacheRead, 80);
  assert.equal(gemini.uncachedInput, 40);

  const geminiSnake = normalizeUsageDetailed({
    usage: { prompt_token_count: '64', candidates_token_count: '8', cached_content_token_count: '24' },
  });
  assert.equal(geminiSnake.cacheDialect, 'gemini');
  assert.equal(geminiSnake.input, 64);
  assert.equal(geminiSnake.cacheRead, 24);

  const bedrock = normalizeUsageDetailed({
    usage: { inputTokens: '100', outputTokens: '20', cacheReadInputTokens: '40', cacheWriteInputTokens: '10' },
  });
  assert.equal(bedrock.cacheDialect, 'bedrock');
  assert.equal(bedrock.input, 150);
  assert.equal(bedrock.output, 20);
  assert.equal(bedrock.cacheRead, 40);
  assert.equal(bedrock.cacheWriteTotal, 10);
  assert.equal(bedrock.uncachedInput, 100);
  assert.equal(bedrock.missInput, 110);

  const mixed = normalizeUsageDetailed({
    prompt_tokens: '200',
    completion_tokens: '10',
    cache_read_input_tokens: '100',
    cache_creation_input_tokens: '50',
  });
  assert.equal(mixed.cacheDialect, 'anthropic');
  assert.equal(mixed.input, 200);
  assert.equal(mixed.cacheRead, 100);
  assert.equal(mixed.cacheWriteTotal, 50);
  assert.equal(mixed.uncachedInput, 50);
  assert.equal(mixed.uncachedInput + mixed.cacheRead + mixed.cacheWriteTotal, mixed.input);

  const topLevel = normalizeUsageDetailed({ input_tokens: '120', output_tokens: '5', cached_tokens: '40' });
  assert.equal(topLevel.cacheDialect, 'openai-top-level');
  assert.equal(topLevel.input, 120);
  assert.equal(topLevel.cacheRead, 40);
});

test('缓存画像：模型名优先于 provider 别名，OpenRouter/Claude 与长尾别名全覆盖', () => {
  const gptOnDeepSeek = builtinCacheProfile({ providerId: 'deepseek', model: 'gpt-4o' });
  assert.equal(gptOnDeepSeek.family, 'openai');
  assert.equal(gptOnDeepSeek.hints.promptCacheKey, true);

  const claudeRelay = builtinCacheProfile({ providerId: 'openrouter', model: 'anthropic/claude-sonnet-4' });
  assert.equal(claudeRelay.family, 'anthropic');
  assert.equal(claudeRelay.mechanism, 'automatic');
  assert.deepEqual(claudeRelay.hints, {});

  assert.equal(builtinCacheProfile({ providerId: 'vertex', model: 'custom-model' }).family, 'gemini');
  assert.equal(builtinCacheProfile({ providerId: 'moonshotai', model: 'custom-model' }).family, 'kimi');
  assert.equal(builtinCacheProfile({ providerId: 'z-ai', model: 'custom-model' }).family, 'glm');
  assert.equal(builtinCacheProfile({ providerId: 'x-ai', model: 'custom-model' }).family, 'xai');
  assert.equal(builtinCacheProfile({ providerId: 'mistralai', model: 'custom-model' }).family, 'mistral');
  assert.equal(builtinCacheProfile({ providerId: 'ollama', model: 'custom-model' }).family, 'local');
  assert.equal(builtinCacheProfile({ providerId: 'bedrock', model: 'anthropic.claude-3-7-sonnet' }).family, 'anthropic');
  assert.equal(builtinCacheProfile({ providerId: 'unknown-vendor', model: 'custom-model' }).family, 'generic');
});

test('网关 422 unknown field prompt_cache_key：自动剥离提示重试并记住该路由', async () => {
  const bodies: Record<string, unknown>[] = [];
  const server = createServer((req: IncomingMessage, res: ServerResponse) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => chunks.push(chunk));
    req.on('end', () => {
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}') as Record<string, unknown>;
      bodies.push(body);
      if (bodies.length === 1) {
        res.writeHead(422, { 'Content-Type': 'application/json' });
        res.end('{"error":"unknown field prompt_cache_key"}');
        return;
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end('{"ok":true}');
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  clearDisabledHints();
  try {
    const plan: ChatCachePlan = { promptCacheKey: true };
    const options: ChatOptions = { model: 'custom-model', cachePlan: plan };
    const res = await postWithCacheRetry(options, {
      url: `http://127.0.0.1:${address.port}/v1/chat/completions`,
      headers: { 'Content-Type': 'application/json' },
      signal: new AbortController().signal,
      providerId: 'gateway',
      model: 'custom-model',
      buildBody: (opts) => ({
        model: opts.model,
        prompt_cache_key: opts.cachePlan?.promptCacheKey ? 'cache-key' : undefined,
      }),
      degrade: degradeOpenAIHints,
    });
    assert.equal(res.status, 200);
    assert.equal(bodies.length, 2);
    assert.equal(bodies[0]?.prompt_cache_key, 'cache-key');
    assert.equal('prompt_cache_key' in (bodies[1] ?? {}), false);
    assert.deepEqual(disabledHintsFor('gateway', 'custom-model'), ['promptCacheKey']);
  } finally {
    clearDisabledHints();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
