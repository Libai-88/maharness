#!/usr/bin/env tsx
/**
 * scripts/provider-release-acceptance.ts —— 多供应商发布验收（对标 LiteLLM provider release gate）。
 * 默认用本地回放端点验收 OpenAI / Anthropic / Gemini 协议流式文本与 usage；
 * 设置 PROVIDER_RELEASE_LIVE=1 时读取 PROVIDER_RELEASE_TARGETS（JSON 数组）对真实网关执行最小文本请求。
 * 凭据只从环境变量读取，不写入仓库或输出。
 */
import { createServer, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { createProvider } from '../core/chat/provider';

type Protocol = 'openai' | 'anthropic' | 'gemini';
interface LiveTarget {
  protocol: Protocol;
  baseUrl: string;
  apiKey: string;
  model: string;
}

const sse = (payload: unknown) => `data: ${JSON.stringify(payload)}\n\n`;

function replay(protocol: Protocol, res: ServerResponse): void {
  res.writeHead(200, { 'Content-Type': 'text/event-stream' });
  if (protocol === 'openai') {
    res.write(sse({ choices: [{ delta: { content: 'pong' } }] }));
    res.write(sse({ choices: [{ delta: {}, finish_reason: 'stop' }], usage: { prompt_tokens: 4, completion_tokens: 1 } }));
    res.end('data: [DONE]\n\n');
    return;
  }
  if (protocol === 'anthropic') {
    for (const event of [
      { type: 'message_start', message: { model: 'claude', usage: { input_tokens: 4 } } },
      { type: 'content_block_start', index: 0, content_block: { type: 'text' } },
      { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'pong' } },
      { type: 'content_block_stop', index: 0 },
      { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 1 } },
      { type: 'message_stop' },
    ]) {
      res.write(sse(event));
    }
    res.end();
    return;
  }
  res.write(
    sse({
      candidates: [{ content: { role: 'model', parts: [{ text: 'pong' }] }, finishReason: 'STOP' }],
      usageMetadata: { promptTokenCount: 4, candidatesTokenCount: 1 },
    }),
  );
  res.end();
}

function startReplayServer(): Promise<{ baseUrl: string; close: () => Promise<void> }> {
  const server = createServer((req, res) => {
    req.resume();
    req.on('end', () => {
      const url = String(req.url ?? '');
      const protocol: Protocol = url.startsWith('/v1/messages')
        ? 'anthropic'
        : url.includes(':streamGenerateContent')
          ? 'gemini'
          : 'openai';
      replay(protocol, res);
    });
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      resolve({
        baseUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
        close: () => new Promise<void>((done) => server.close(() => done())),
      });
    });
  });
}

function liveTargets(): LiveTarget[] {
  const raw = process.env.PROVIDER_RELEASE_TARGETS;
  if (!raw) return [];
  const parsed = JSON.parse(raw) as unknown;
  if (!Array.isArray(parsed)) throw new Error('PROVIDER_RELEASE_TARGETS 必须是 JSON 数组');
  return parsed.filter(
    (item): item is LiveTarget => !!item && typeof item === 'object' && typeof (item as LiveTarget).baseUrl === 'string',
  );
}

async function check(protocol: Protocol, baseUrl: string, apiKey: string, model: string) {
  try {
    const provider = createProvider({ id: `release-${protocol}`, baseUrl, apiKey, model, protocol });
    let text = '';
    let input = 0;
    let output = 0;
    for await (const chunk of provider.chat([{ role: 'user', content: 'Reply with pong only.' }], { model })) {
      if (chunk.type === 'delta') text += chunk.text;
      else if (chunk.type === 'usage') {
        input = chunk.input;
        output = chunk.output;
      }
    }
    const ok = text.trim().length > 0 && input > 0 && output > 0;
    return { protocol, model, ok, text: text.slice(0, 40), input, output, ...(ok ? {} : { error: '缺少文本或 usage' }) };
  } catch (error) {
    return { protocol, model, ok: false, error: error instanceof Error ? error.message : String(error) };
  }
}

async function main(): Promise<void> {
  const live = process.env.PROVIDER_RELEASE_LIVE === '1';
  let replayServer: Awaited<ReturnType<typeof startReplayServer>> | undefined;
  try {
    let targets: LiveTarget[];
    if (live) {
      targets = liveTargets();
      if (!targets.length) throw new Error('PROVIDER_RELEASE_LIVE=1 时必须提供 PROVIDER_RELEASE_TARGETS');
    } else {
      const replay = await startReplayServer();
      replayServer = replay;
      targets = (['openai', 'anthropic', 'gemini'] as const).map((protocol) => ({
        protocol,
        baseUrl: replay.baseUrl,
        apiKey: 'local-replay',
        model: protocol === 'anthropic' ? 'claude-sonnet-4-5' : protocol === 'gemini' ? 'gemini-2.5-flash' : 'gpt-4o-mini',
      }));
    }
    const results = [];
    for (const target of targets) results.push(await check(target.protocol, target.baseUrl, target.apiKey, target.model));
    const ok = results.length > 0 && results.every((item) => item.ok);
    console.log(JSON.stringify({ mode: live ? 'live' : 'replay', ok, results }, null, 2));
    if (!ok) process.exitCode = 1;
  } finally {
    await replayServer?.close();
  }
}

void main();
