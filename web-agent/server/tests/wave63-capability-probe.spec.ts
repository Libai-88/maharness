import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import {
  extractStreamCalls,
  extractNonStreamCalls,
  probeExtendedToolCapabilities,
  finalizeAndSaveToolCheck,
  mergeExtendedToolCheck,
} from '../model-tool-capabilities';
import { modelCheckFingerprint, toolCheckView } from '../model-tool-check';
import type { ModelToolCheck } from '../model-tool-check';

const provider = { id: 'prov-cap', baseUrl: 'http://127.0.0.1:3425/v1', protocol: 'openai', apiKey: 'magpie', model: 'm1' };

function memoryStore(initial?: ModelToolCheck) {
  const map = new Map<string, ModelToolCheck>();
  if (initial) map.set(`${provider.id}::m1`, initial);
  return {
    runs: {
      modelToolCheck: (p: string, m: string) => map.get(`${p}::${m}`),
      saveModelToolCheck: (p: string, m: string, c: ModelToolCheck) => {
        map.set(`${p}::${m}`, c);
      },
    },
    get: (p: string, m: string) => map.get(`${p}::${m}`),
  };
}

function jsonResp(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

describe('Wave 6.3 流式/并行工具能力真实探测与缓存', () => {
  test('extractStreamCalls 支持 OpenAI 分片 SSE / Anthropic 事件 SSE / Ollama NDJSON', () => {
    const openaiRaw = [
      'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"function":{"name":"con","arguments":"{\\"no"}}]}}]}',
      'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"function":{"arguments":"nce\\":\\"v1\\"}"}}]}}]}',
      'data: [DONE]',
    ].join('\n');
    assert.deepEqual(extractStreamCalls(openaiRaw, 'openai'), [{ name: 'con', args: '{"nonce":"v1"}' }]);

    const anthropicRaw = [
      'data: {"type":"content_block_start","index":0,"content_block":{"type":"tool_use","name":"acall"}}',
      'data: {"type":"content_block_delta","index":0,"delta":{"type":"input_json_delta","partial_json":"{\\"nonce\\":"}}',
      'data: {"type":"content_block_delta","index":0,"delta":{"type":"input_json_delta","partial_json":"\\"v2\\"}"}}',
    ].join('\n');
    assert.deepEqual(extractStreamCalls(anthropicRaw, 'anthropic'), [{ name: 'acall', args: '{"nonce":"v2"}' }]);

    const ollamaRaw = '{"message":{"tool_calls":[{"function":{"name":"ocall","arguments":{"nonce":"v3"}}}]}}\n';
    assert.equal(extractStreamCalls(ollamaRaw, 'ollama')[0]?.name, 'ocall');
  });

  test('extractNonStreamCalls 支持 OpenAI / Anthropic 响应', () => {
    assert.deepEqual(
      extractNonStreamCalls({ choices: [{ message: { tool_calls: [{ function: { name: 'f', arguments: '{"x":1}' } }] } }] }, 'openai'),
      [{ name: 'f', args: '{"x":1}' }],
    );
    assert.deepEqual(
      extractNonStreamCalls(
        {
          content: [
            { type: 'tool_use', name: 'af', input: { x: 2 } },
            { type: 'text', text: 'hi' },
          ],
        },
        'anthropic',
      ),
      [{ name: 'af', args: { x: 2 } }],
    );
  });

  test('probeExtendedToolCapabilities：流式分片 nonce 正确且并行两工具齐全 → true/true', async () => {
    const res = await probeExtendedToolCapabilities({
      ...provider,
      fetchImpl: async (_u, init) => {
        const body = JSON.parse(String(init.body)) as Record<string, any>;
        if (body.stream === true) {
          const tool = body.tools[0].function;
          const nonce = tool.parameters.properties.nonce.enum[0] as string;
          const args = JSON.stringify({ nonce });
          const sse = [
            `data: {"choices":[{"delta":{"tool_calls":[{"index":0,"function":{"name":"confirm_stream_tool","arguments":${JSON.stringify(args.slice(0, 12))}}}]}}]}`,
            `data: {"choices":[{"delta":{"tool_calls":[{"index":0,"function":{"arguments":${JSON.stringify(args.slice(12))}}}]}}]}`,
            'data: [DONE]',
          ].join('\n\n');
          return new Response(sse, { status: 200, headers: { 'content-type': 'text/event-stream' } });
        }
        const names = (body.tools as any[]).map((t) => t.function.parameters.properties);
        const l = names[0].leftCode.enum[0] as string;
        const r = names[1].rightCode.enum[0] as string;
        return jsonResp({
          choices: [
            {
              message: {
                tool_calls: [
                  { function: { name: 'check_left_marker', arguments: JSON.stringify({ leftCode: l }) } },
                  { function: { name: 'check_right_marker', arguments: JSON.stringify({ rightCode: r }) } },
                ],
              },
            },
          ],
        });
      },
    });
    assert.deepEqual(res, { streamingToolCalls: true, parallelToolCalls: true });
  });

  test('probeExtendedToolCapabilities：2xx 但缺工具 → false；transport 500 或抛错 → undefined（不视为不支持）', async () => {
    const notSupported = await probeExtendedToolCapabilities({
      ...provider,
      fetchImpl: async (_u, init) => {
        const body = JSON.parse(String(init.body)) as Record<string, any>;
        if (body.stream === true) {
          return new Response('data: {"choices":[{"delta":{"content":"just text"}}]}\n\ndata: [DONE]\n\n', { status: 200 });
        }
        return jsonResp({ choices: [{ message: { content: 'no tools' } }] });
      },
    });
    assert.deepEqual(notSupported, { streamingToolCalls: false, parallelToolCalls: false });

    const transportFail = await probeExtendedToolCapabilities({
      ...provider,
      fetchImpl: async (_u, init) => {
        if (init.method === 'POST' && String(init.body).includes('"stream":true')) return jsonResp({ error: 'busy' }, 503);
        throw new Error('ECONNRESET');
      },
    });
    assert.deepEqual(transportFail, {});
  });

  test('finalizeAndSaveToolCheck 合并缓存：transport 失败保留旧值，新实测覆盖旧值，指纹变化不沿用旧值', async () => {
    const prev: ModelToolCheck = {
      status: 'confirmed',
      checkedAt: 100,
      fingerprint: modelCheckFingerprint(provider),
      streamingToolCalls: true,
      parallelToolCalls: true,
    };
    const st = memoryStore(prev);
    // 本次流式/并行都 transport 500 → 保留旧 true
    await finalizeAndSaveToolCheck(st, provider, 'm1', { status: 'confirmed', checkedAt: 200, fingerprint: prev.fingerprint }, async () =>
      jsonResp({}, 500),
    );
    const kept = st.get(provider.id, 'm1');
    assert.ok(kept);
    assert.equal(kept.streamingToolCalls, true);
    assert.equal(kept.parallelToolCalls, true);
    assert.equal(kept.checkedAt, 200);
    assert.equal(toolCheckView(st, provider, 'm1').streamingToolCalls, true);

    // 指纹不匹配（改了 apiKey）时 view 不泄漏旧探测
    const changedProvider = { ...provider, apiKey: 'changed-key' };
    assert.deepEqual(toolCheckView(st, changedProvider, 'm1'), { status: 'unknown' });

    // mergeExtendedToolCheck 单测：新 false 覆盖旧 true
    const merged = mergeExtendedToolCheck({ ...prev, checkedAt: 300 }, prev, { streamingToolCalls: false });
    assert.equal(merged.streamingToolCalls, false);
    assert.equal(merged.parallelToolCalls, true);
  });
});
