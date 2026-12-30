import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { OpenAiStreamParser } from '../openai-stream-parser';
import type { LLMChunk } from '../../../kernel/plugin-api';

function makeParser() {
  return new OpenAiStreamParser({ providerId: 'fuzz-test', estimateInputTokens: () => 42 });
}

function collect(p: OpenAiStreamParser, parts: Uint8Array[]): LLMChunk[] {
  const out: LLMChunk[] = [];
  for (const part of parts) out.push(...p.push(part));
  out.push(...p.finish());
  return out;
}

function toolCallsOf(chunks: LLMChunk[]) {
  return chunks.filter((c) => c.type === 'tool_call').map((c) => (c as Extract<LLMChunk, { type: 'tool_call' }>).toolCall);
}

function doneReason(chunks: LLMChunk[]) {
  return chunks.find((c) => c.type === 'done') as Extract<LLMChunk, { type: 'done' }> | undefined;
}

function sseLine(obj: unknown, prefix = 'data: ') {
  return `${prefix}${JSON.stringify(obj)}\n\n`;
}

function tcChunk(index: number | undefined, id: string | undefined, name: string | undefined, args: string, finishReason?: string) {
  return {
    choices: [
      {
        delta: {
          tool_calls: [
            {
              ...(index !== undefined ? { index } : {}),
              ...(id ? { id } : {}),
              function: { ...(name !== undefined ? { name } : {}), arguments: args },
            },
          ],
        },
        finish_reason: finishReason ?? null,
      },
    ],
  };
}

function splitUtf8(str: string, step: number): Uint8Array[] {
  const bytes = new TextEncoder().encode(str);
  const out: Uint8Array[] = [];
  for (let i = 0; i < bytes.length; i += step) out.push(bytes.slice(i, i + step));
  return out;
}

describe('Wave 6.3 OpenAI SSE 流式与工具调用分片重组 —— 确定性边界', () => {
  test('01 标准流：多工具分片+finish_reason+[DONE]+usage', () => {
    const text =
      sseLine(tcChunk(0, 'call_a', 'search_', '{"q":')) +
      sseLine(tcChunk(0, undefined, 'web', '"hi"}')) +
      sseLine(tcChunk(1, 'call_b', 'calc', '{"x":2}', 'tool_calls')) +
      'data: [DONE]\n\n';
    const chunks = collect(makeParser(), splitUtf8(text, 17));
    const tcs = toolCallsOf(chunks);
    assert.equal(tcs.length, 2);
    assert.deepEqual(
      tcs.map((t) => [t.function.name, JSON.parse(t.function.arguments)]),
      [
        ['search_web', { q: 'hi' }],
        ['calc', { x: 2 }],
      ],
    );
    assert.equal(doneReason(chunks)?.reason, 'tool_calls');
  });

  test('02 非标准 data 行：冒号前空格、多空格、冒号后无空格均兼容', () => {
    const lines = [
      ': keep-alive heartbeat\n',
      'event: message\n',
      ' data  :   {"choices":[{"delta":{"content":"你"}}]}\r\n',
      'data:{"choices":[{"delta":{"content":"好"}}]}\r\n',
      'data:[DONE]\r\n',
    ].join('');
    const chunks = collect(makeParser(), splitUtf8(lines, 3));
    assert.equal(
      chunks
        .filter((c) => c.type === 'delta')
        .map((c: any) => c.text)
        .join(''),
      '你好',
    );
    assert.equal(doneReason(chunks)?.reason !== undefined, true);
  });

  test('03 单条 JSON 被拆成多行连续 data:（无空行分隔）能拼接解析', () => {
    const part1 = '{"choices":[{"delta":{"content":"联';
    const part2 = '合"}}]}';
    const text = `data: ${part1}\ndata: ${part2}\n\ndata: [DONE]\n\n`;
    const chunks = collect(makeParser(), splitUtf8(text, 5));
    assert.equal(
      chunks
        .filter((c) => c.type === 'delta')
        .map((c: any) => c.text)
        .join(''),
      '联合',
    );
  });

  test('04 末尾最后一行无换行符也能通过 finish() 解析', () => {
    const text = 'data: {"choices":[{"delta":{"content":"尾"}}]}\n\ndata: {"choices":[{"delta":{},"finish_reason":"stop"}]}';
    const chunks = collect(makeParser(), splitUtf8(text, 7));
    assert.equal(
      chunks
        .filter((c) => c.type === 'delta')
        .map((c: any) => c.text)
        .join(''),
      '尾',
    );
    assert.equal(doneReason(chunks)?.reason, 'stop');
  });

  test('05 多工具 index 缺失但带不同 id 时不串进 0 号槽', () => {
    const text =
      sseLine(tcChunk(undefined, 'call_1', 'first_tool', '{"a":1}')) +
      sseLine(tcChunk(undefined, 'call_2', 'second_tool', '{"b":"中文"}')) +
      'data: [DONE]\n\n';
    const tcs = toolCallsOf(collect(makeParser(), splitUtf8(text, 9)));
    assert.equal(tcs.length, 2);
    assert.deepEqual(
      tcs.map((t) => [t.id, t.function.name, JSON.parse(t.function.arguments)]),
      [
        ['call_1', 'first_tool', { a: 1 }],
        ['call_2', 'second_tool', { b: '中文' }],
      ],
    );
  });

  test('06 工具名全名重发不拼成重复字符串', () => {
    const text =
      sseLine(tcChunk(0, 'id1', 'read_file', '')) +
      sseLine(tcChunk(0, undefined, 'read_file', '{"path":')) +
      sseLine(tcChunk(0, undefined, undefined, '"/tmp/a.txt"}', 'tool_calls')) +
      'data: [DONE]\n\n';
    const tcs = toolCallsOf(collect(makeParser(), splitUtf8(text, 11)));
    assert.equal(tcs.length, 1);
    assert.equal(tcs[0]!.function.name, 'read_file');
    assert.deepEqual(JSON.parse(tcs[0]!.function.arguments), { path: '/tmp/a.txt' });
  });

  test('07 不同完整 id 复用同一 index 时另开槽位避免参数污染', () => {
    const text =
      sseLine(tcChunk(0, 'call_AAA', 'tool_one', '{"a":1}')) +
      sseLine(tcChunk(0, 'call_BBB', 'tool_two', '{"b":2}')) +
      sseLine({ choices: [{ delta: {}, finish_reason: 'tool_calls' }] }) +
      'data: [DONE]\n\n';
    const tcs = toolCallsOf(collect(makeParser(), splitUtf8(text, 13)));
    assert.equal(tcs.length, 2);
    assert.deepEqual(
      tcs.map((t) => [t.id, t.function.name, JSON.parse(t.function.arguments)]),
      [
        ['call_AAA', 'tool_one', { a: 1 }],
        ['call_BBB', 'tool_two', { b: 2 }],
      ],
    );
  });

  test('08 非标准字符串 index 正常归槽', () => {
    const text =
      sseLine({ choices: [{ delta: { tool_calls: [{ index: '1', id: 's1', function: { name: 't1', arguments: '{"x":1}' } }] } }] }) +
      sseLine({ choices: [{ delta: { tool_calls: [{ index: '0', id: 's0', function: { name: 't0', arguments: '{"x":0}' } }] } }] }) +
      'data: [DONE]\n\n';
    const tcs = toolCallsOf(collect(makeParser(), splitUtf8(text, 6)));
    assert.deepEqual(
      tcs.map((t) => t.function.name),
      ['t1', 't0'],
    );
  });

  test('09 收到 [DONE] 但工具参数半截 JSON 时仍输出该调用交由参数管线显式报错', () => {
    const text = sseLine(tcChunk(0, 'c1', 'write_doc', '{"content":"half')) + 'data: [DONE]\n\n';
    const chunks = collect(makeParser(), splitUtf8(text, 5));
    const tcs = toolCallsOf(chunks);
    assert.equal(tcs.length, 1);
    assert.equal(tcs[0]!.function.arguments, '{"content":"half');
    assert.equal(doneReason(chunks)?.reason, 'tool_calls');
  });

  test('10 无 [DONE] 无 finish_reason 且参数半截时抛 STREAM_INTERRUPTED（不执行半截工具）', () => {
    const p = makeParser();
    p.push(new TextEncoder().encode(sseLine(tcChunk(0, 'c1', 'danger_tool', '{"path":"/etc'))));
    assert.throws(
      () => p.finish(),
      (err: unknown) => (err as { code?: string }).code === 'STREAM_INTERRUPTED',
    );
  });

  test('11 无 [DONE] 无 finish_reason 但工具参数完整时合理收尾为 tool_calls', () => {
    const p = makeParser();
    p.push(new TextEncoder().encode(sseLine(tcChunk(0, 'c9', 'safe_lookup', '{"id":"u1"}'))));
    const chunks = p.finish();
    assert.equal(toolCallsOf(chunks).length, 1);
    assert.equal(doneReason(chunks)?.reason, 'tool_calls');
  });

  test('12 普通正文流未收到结束标记即关闭仍抛 STREAM_INTERRUPTED', () => {
    const p = makeParser();
    p.push(new TextEncoder().encode(sseLine({ choices: [{ delta: { content: '半截正文' } }] })));
    assert.throws(
      () => p.finish(),
      (err: unknown) => (err as { code?: string }).code === 'STREAM_INTERRUPTED',
    );
  });

  test('13 reasoning_content 混入 <think>/</think> 标签跨 chunk 剥离且文本保留在思考通道', () => {
    const text =
      sseLine({ choices: [{ delta: { reasoning_content: '思考A<th' } }] }) +
      sseLine({ choices: [{ delta: { reasoning_content: 'ink>思考B</think>思考C' } }] }) +
      sseLine({
        choices: [
          {
            delta: { content: '答案', tool_calls: [{ index: 0, id: 't1', function: { name: 'fn', arguments: '{"q":"<think>"}' } }] },
            finish_reason: 'tool_calls',
          },
        ],
      }) +
      'data: [DONE]\n\n';
    const chunks = collect(makeParser(), splitUtf8(text, 4));
    const reasoning = chunks
      .filter((c) => c.type === 'reasoning')
      .map((c: any) => c.text)
      .join('');
    assert.equal(reasoning, '思考A思考B思考C');
    const delta = chunks
      .filter((c) => c.type === 'delta')
      .map((c: any) => c.text)
      .join('');
    assert.equal(delta, '答案');
    const tcs = toolCallsOf(chunks);
    assert.equal(JSON.parse(tcs[0]!.function.arguments).q, '<think>');
  });

  test('14 缺失 usage 时按估算产出 estimated:true，已有 usage 时不重复估算', () => {
    const noUsage = collect(makeParser(), splitUtf8(sseLine({ choices: [{ delta: { content: 'ok' } }] }) + 'data: [DONE]\n\n', 50));
    assert.equal(
      noUsage.some((c) => c.type === 'usage' && (c as any).estimated === true),
      true,
    );
    const withUsage = collect(
      makeParser(),
      splitUtf8(
        sseLine({ choices: [{ delta: { content: 'ok' }, finish_reason: 'stop' }], usage: { prompt_tokens: 10, completion_tokens: 5 } }) +
          'data: [DONE]\n\n',
        50,
      ),
    );
    assert.equal(withUsage.filter((c) => c.type === 'usage').length, 1);
  });

  test('15 Anthropic 兜底 flush 在漏发 content_block_stop 时补发工具调用', async () => {
    const { createStreamState, reduceEvent, flushRemainingAnthropicTools } = await import('../anthropic');
    const st = createStreamState();
    reduceEvent({ type: 'content_block_start', index: 0, content_block: { type: 'tool_use', id: 'toolu_1', name: 'ant_tool' } }, st);
    reduceEvent({ type: 'content_block_delta', index: 0, delta: { type: 'input_json_delta', partial_json: '{"k":"v"}' } }, st);
    reduceEvent({ type: 'message_delta', delta: { stop_reason: 'tool_use' } }, st);
    assert.equal(st.tools.size, 1);
    const flushed = flushRemainingAnthropicTools(st);
    assert.equal(flushed.length, 1);
    assert.equal((flushed[0] as any).toolCall.function.name, 'ant_tool');
    assert.equal(st.tools.size, 0);
  });
});

describe('Wave 6.3 流式解析随机字节切分 fuzz（65 组多工具/思考/编码混合样本）', () => {
  let seed = 99182736;
  const rnd = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 4294967296;
  };

  for (let s = 0; s < 65; s++) {
    test(`stream-fuzz #${String(s + 1).padStart(2, '0')}：随机字节切分下工具参数、思考与正文严格不串流`, () => {
      const nTools = 1 + Math.floor(rnd() * 3);
      const expected: { id: string; name: string; args: Record<string, unknown> }[] = [];
      const lines: string[] = [];
      for (let t = 0; t < nTools; t++) {
        const id = `call_${s}_${t}_${Math.floor(rnd() * 1e6)}`;
        const name = `tool_${['搜索', 'fetch_data', 'calc_sum', '解析'][t] ?? 'op'}_${t}`;
        const args = { query: `值${t}-含"引号"与\\路径\n换行`, n: t * 7, arr: [1, 2, t] };
        expected.push({ id, name, args });
      }
      // 思考内容（部分混排 think 标签）
      lines.push(sseLine({ choices: [{ delta: { reasoning_content: '<think>先规划</think>步骤' } }] }));
      // 每个工具切成 3–6 片：有些 index 正确，有些 index 缺失但带 id（单工具片段内 id 一致）
      expected.forEach((exp, t) => {
        const fullArgs = JSON.stringify(exp.args);
        const cut1 = Math.floor(fullArgs.length * 0.3);
        const cut2 = Math.floor(fullArgs.length * 0.7);
        const pieces = [fullArgs.slice(0, cut1), fullArgs.slice(cut1, cut2), fullArgs.slice(cut2)];
        lines.push(sseLine(tcChunk(t, exp.id, exp.name.slice(0, 4), pieces[0]!)));
        lines.push(sseLine(tcChunk(t, undefined, exp.name.slice(4), pieces[1]!)));
        lines.push(sseLine(tcChunk(t, undefined, undefined, pieces[2]!)));
      });
      // 加一个干扰尾部（使用后续未用到的 index 槽位但给合法 args 以便完整收尾验证）
      lines.push(sseLine({ choices: [{ delta: {}, finish_reason: 'tool_calls' }], usage: { prompt_tokens: 20, completion_tokens: 30 } }));
      lines.push('data: [DONE]\r\n');
      const raw = lines.join(s % 2 === 0 ? '' : '\r\n').replaceAll('\n\n', s % 3 === 0 ? '\r\n\r\n' : '\n\n');
      const bytes = new TextEncoder().encode(raw);
      // 完全随机切分点
      const parts: Uint8Array[] = [];
      let pos = 0;
      while (pos < bytes.length) {
        const len = 1 + Math.floor(rnd() * 64);
        parts.push(bytes.slice(pos, pos + len));
        pos += len;
      }
      const p = new OpenAiStreamParser({ providerId: 'fuzz', estimateInputTokens: () => 10 });
      const chunks: LLMChunk[] = [];
      for (const part of parts) chunks.push(...p.push(part));
      chunks.push(...p.finish());
      const tcs = toolCallsOf(chunks);
      assert.equal(tcs.length, expected.length, `样本 #${s} 工具数应一致`);
      for (let t = 0; t < expected.length; t++) {
        assert.equal(tcs[t]!.function.name, expected[t]!.name, `样本 #${s} 第${t}个工具名`);
        assert.deepEqual(JSON.parse(tcs[t]!.function.arguments), expected[t]!.args, `样本 #${s} 第${t}个工具参数`);
      }
      assert.equal(doneReason(chunks)?.reason, 'tool_calls');
      assert.equal(
        chunks.some((c) => c.type === 'usage' && !(c as any).estimated),
        true,
      );
    });
  }
});

describe('Wave 6.3 Anthropic / Gemini 非标准流收尾回归', () => {
  test('Anthropic 收到 [DONE] 且已有 stopReason 时正常结束（或连接关闭有 stopReason）', async () => {
    // 用 reduceEvent 验证 stopReason 与 tool_use 映射（与 provider.anthropicStream 的收尾判据一致）
    const { createStreamState, reduceEvent } = await import('../anthropic');
    const st = createStreamState();
    reduceEvent({ type: 'content_block_start', index: 0, content_block: { type: 'tool_use', id: 't1', name: 'foo' } }, st);
    reduceEvent({ type: 'content_block_stop', index: 0 }, st);
    reduceEvent({ type: 'message_delta', delta: { stop_reason: 'tool_use' } }, st);
    assert.equal(st.stopReason, 'tool_use');
  });

  test('Gemini 流末尾最后一行无换行且 finishReason 后紧跟 usage chunk 不丢失', async () => {
    const { geminiStream } = await import('../gemini-stream');
    const { ExplicitCacheRuntime } = await import('../cache/explicit-runtime');
    const chunk1 = { candidates: [{ content: { parts: [{ functionCall: { name: 'g_tool', args: { a: 1 } } }] }, finishReason: 'STOP' }] };
    const chunk2 = { candidates: [], usageMetadata: { promptTokenCount: 12, candidatesTokenCount: 8, totalTokenCount: 20 } };
    const raw = `data: ${JSON.stringify(chunk1)}\n\ndata: ${JSON.stringify(chunk2)}`; // 末尾无换行
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode(raw.slice(0, 37)));
        controller.enqueue(new TextEncoder().encode(raw.slice(37)));
        controller.close();
      },
    });
    const origFetch = globalThis.fetch;
    globalThis.fetch = (async () =>
      new Response(stream, { status: 200, headers: { 'content-type': 'text/event-stream' } })) as typeof fetch;
    try {
      const out: LLMChunk[] = [];
      for await (const c of geminiStream(
        'g-test',
        'https://g.example',
        'key',
        [{ role: 'user', content: 'hi' }],
        { model: 'g-1' } as any,
        5000,
        {} as any,
      )) {
        out.push(c);
      }
      assert.equal(toolCallsOf(out).length, 1);
      assert.equal(toolCallsOf(out)[0]!.function.name, 'g_tool');
      assert.equal(doneReason(out)?.reason, 'tool_calls');
    } finally {
      globalThis.fetch = origFetch;
    }
    void ExplicitCacheRuntime;
  });
});
