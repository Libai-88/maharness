/**
 * 多供应商协议兼容矩阵（Wave 5.10-A，对标 LiteLLM provider compatibility matrix）：
 * 本地回放 OpenAI / Anthropic / Gemini 三套 SSE 协议，统一验证流式文本、原生工具调用、
 * usage 归一化、finish_reason 与 401/429/500 错误码（含 Retry-After）映射。
 */
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { createProvider } from '../provider';
import { LLMHttpError } from '../provider-health';
import type { LLMChunk, LLMMessage } from '../../../kernel/types';

type ProtocolName = 'openai' | 'anthropic' | 'gemini';
type ErrorMode = 'ok' | '401' | '429' | '500';

let server: Server;
let base = '';
let errorMode: ErrorMode = 'ok';
const seenPaths: string[] = [];

function jsonLines(res: ServerResponse, frames: string[]): void {
  res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' });
  for (const frame of frames) res.write(frame);
  res.end();
}

function sseJson(payload: unknown): string {
  return `data: ${JSON.stringify(payload)}\n\n`;
}

function respondProtocol(protocol: ProtocolName, res: ServerResponse): void {
  if (protocol === 'openai') {
    jsonLines(res, [
      sseJson({
        model: 'gpt-4o-mini-2024',
        choices: [{ delta: { content: '你好' } }],
      }),
      sseJson({
        model: 'gpt-4o-mini-2024',
        choices: [
          {
            delta: { tool_calls: [{ index: 0, id: 'call_o1', function: { name: 'read_file', arguments: '{"path":' } }] },
          },
        ],
      }),
      sseJson({
        choices: [
          {
            delta: { tool_calls: [{ index: 0, function: { arguments: '"a.ts"}' } }] },
            finish_reason: 'tool_calls',
          },
        ],
        usage: { prompt_tokens: 12, completion_tokens: 7, total_tokens: 19 },
      }),
      'data: [DONE]\n\n',
    ]);
    return;
  }
  if (protocol === 'anthropic') {
    jsonLines(res, [
      sseJson({ type: 'message_start', message: { model: 'claude-sonnet-4-5', usage: { input_tokens: 12 } } }),
      sseJson({ type: 'content_block_start', index: 0, content_block: { type: 'text' } }),
      sseJson({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: '你好' } }),
      sseJson({ type: 'content_block_stop', index: 0 }),
      sseJson({ type: 'content_block_start', index: 1, content_block: { type: 'tool_use', id: 'tu_1', name: 'read_file' } }),
      sseJson({ type: 'content_block_delta', index: 1, delta: { type: 'input_json_delta', partial_json: '{"path":"a.ts"}' } }),
      sseJson({ type: 'content_block_stop', index: 1 }),
      sseJson({ type: 'message_delta', delta: { stop_reason: 'tool_use' }, usage: { output_tokens: 7 } }),
      sseJson({ type: 'message_stop' }),
    ]);
    return;
  }
  jsonLines(res, [
    sseJson({
      modelVersion: 'gemini-2.5-flash-001',
      candidates: [{ content: { role: 'model', parts: [{ text: '你好' }] } }],
    }),
    sseJson({
      candidates: [
        {
          content: { role: 'model', parts: [{ functionCall: { name: 'read_file', args: { path: 'a.ts' } } }] },
          finishReason: 'STOP',
        },
      ],
      usageMetadata: { promptTokenCount: 12, candidatesTokenCount: 7 },
    }),
  ]);
}

function pathProtocol(url: string): ProtocolName {
  if (url.startsWith('/v1/messages')) return 'anthropic';
  if (url.includes(':streamGenerateContent')) return 'gemini';
  return 'openai';
}

before(async () => {
  server = createServer((req, res) => {
    const url = String(req.url ?? '');
    seenPaths.push(url);
    req.resume();
    req.on('end', () => {
      if (errorMode !== 'ok') {
        const status = Number(errorMode);
        res.writeHead(status, {
          'Content-Type': 'application/json',
          ...(status === 429 ? { 'Retry-After': '2' } : {}),
        });
        res.end(JSON.stringify({ error: { message: `mock ${status}` } }));
        return;
      }
      respondProtocol(pathProtocol(url), res);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  server.unref();
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

after(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

function providerFor(protocol: ProtocolName) {
  const model = protocol === 'anthropic' ? 'claude-sonnet-4-5' : protocol === 'gemini' ? 'gemini-2.5-flash' : 'gpt-4o-mini';
  return createProvider({ id: `matrix-${protocol}`, baseUrl: base, apiKey: 'test-key', model, protocol });
}

async function collect(protocol: ProtocolName, messages: LLMMessage[]): Promise<LLMChunk[]> {
  const chunks: LLMChunk[] = [];
  const provider = providerFor(protocol);
  for await (const chunk of provider.chat(messages, { model: provider.defaultModel })) chunks.push(chunk);
  return chunks;
}

describe('多供应商协议兼容矩阵（本地回放）', () => {
  test('OpenAI / Anthropic / Gemini 均正确产出文本、工具调用、usage 与 finish_reason', async () => {
    for (const protocol of ['openai', 'anthropic', 'gemini'] as const) {
      errorMode = 'ok';
      const chunks = await collect(protocol, [
        { role: 'system', content: '你是测试助手' },
        { role: 'user', content: '读文件' },
      ]);
      const text = chunks
        .filter((chunk): chunk is Extract<LLMChunk, { type: 'delta' }> => chunk.type === 'delta')
        .map((chunk) => chunk.text)
        .join('');
      assert.equal(text, '你好', `${protocol} 流式文本`);
      const tool = chunks.find((chunk) => chunk.type === 'tool_call') as Extract<LLMChunk, { type: 'tool_call' }> | undefined;
      assert.equal(tool?.toolCall.function.name, 'read_file', `${protocol} 工具名`);
      assert.deepEqual(JSON.parse(tool?.toolCall.function.arguments ?? '{}'), { path: 'a.ts' }, `${protocol} 工具参数`);
      const usage = chunks.find((chunk) => chunk.type === 'usage') as Extract<LLMChunk, { type: 'usage' }> | undefined;
      assert.deepEqual([usage?.input, usage?.output], [12, 7], `${protocol} usage`);
      const done = chunks[chunks.length - 1] as Extract<LLMChunk, { type: 'done' }>;
      assert.equal(done.type, 'done');
      assert.equal(done.reason, 'tool_calls', `${protocol} finish_reason 归一化`);
    }
  });

  test('三协议统一错误码矩阵：401 认证、429 带 Retry-After、500 瞬时故障', async () => {
    for (const protocol of ['openai', 'anthropic', 'gemini'] as const) {
      for (const mode of ['401', '429', '500'] as const) {
        errorMode = mode;
        await assert.rejects(
          () => collect(protocol, [{ role: 'user', content: 'ping' }]),
          (error: unknown) => {
            assert.ok(error instanceof LLMHttpError, `${protocol} ${mode} 应为 LLMHttpError`);
            assert.equal(error.status, Number(mode));
            if (mode === '429') assert.equal(error.retryAfterMs, 2000, `${protocol} Retry-After 解析`);
            return true;
          },
        );
      }
    }
    errorMode = 'ok';
  });
});
