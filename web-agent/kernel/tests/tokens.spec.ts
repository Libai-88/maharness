import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { allocateTokenBudget, countMessageTokens, deterministicInputTokenUpperBound, estimateTokens, sharedPrefixTokens } from '../tokens';

describe('allocateTokenBudget', () => {
  test('分项总和稳定等于总预算，剩余额度归历史', () => {
    const budget = allocateTokenBudget(10_000);
    assert.equal(budget.total, 10_000);
    assert.equal(budget.system + budget.task + budget.history + budget.tools + budget.memory + budget.output, 10_000);
    assert.equal(budget.system, 800);
    assert.equal(budget.task, 800);
    assert.equal(budget.tools, 1200);
    assert.equal(budget.memory, 500);
    assert.equal(budget.output, 1500);
    assert.equal(budget.history, 5_200);
  });

  test('非法或小预算归一化为非负整数，显式保留区不会产生负历史', () => {
    assert.deepEqual(allocateTokenBudget(-1), { total: 0, system: 0, task: 0, history: 0, tools: 0, memory: 0, output: 0 });
    const budget = allocateTokenBudget(10, { system: 20, task: 20, tools: 20, memory: 20, output: 20 });
    assert.equal(budget.history, 0);
    assert.equal(budget.system + budget.task + budget.history + budget.tools + budget.memory + budget.output, 10);
  });

  test('显式保留区为 NaN/Infinity 时退回比例默认，不污染整份分配', () => {
    // 旧实现：Math.floor(NaN) 让 system 变 NaN，随后 remaining 也变 NaN，
    // 六个分项全成 NaN——「分项之和 === total」的契约被破坏，调用方无法复算超限原因。
    const baseline = allocateTokenBudget(10_000);
    for (const bad of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
      const budget = allocateTokenBudget(10_000, { system: bad });
      assert.deepEqual(budget, baseline, `system=${String(bad)} 应退回比例默认`);
    }
    const mixed = allocateTokenBudget(10_000, { output: Number.NaN, memory: Infinity });
    assert.equal(mixed.output, baseline.output);
    assert.equal(mixed.memory, baseline.memory);
    const sum = mixed.system + mixed.task + mixed.history + mixed.tools + mixed.memory + mixed.output;
    assert.equal(sum, mixed.total, '分项之和必须仍等于总预算');
  });

  test('非有限总预算归一化为零，不产生 NaN 分项', () => {
    for (const total of [Number.NaN, Number.POSITIVE_INFINITY]) {
      const budget = allocateTokenBudget(total);
      assert.equal(budget.total, 0);
      for (const [key, value] of Object.entries(budget)) assert.equal(value, 0, `${key} 应为 0`);
    }
  });
});

test('单遍扫描估算与正则口径逐值一致，并按消息对象缓存 content 结果', () => {
  const legacy = (text: string) => {
    if (!text) return 0;
    const cjk = (text.match(/[\u4e00-\u9fff\u3040-\u30ff\uac00-\ud7af]/g) ?? []).length;
    const rest = text.length - cjk;
    if (rest <= 0) return cjk;
    const symbols = (text.match(/[{}[\]()<>;:,&|=!+\-*/\\'"`@#$%^~?]/g) ?? []).length;
    return Math.ceil(cjk + rest / (symbols / text.length > 0.1 ? 3 : 4));
  };
  const samples = [
    '',
    'hello world',
    '你好，世界！这是上下文预算。',
    'const x = {a: [1, 2, 3]}; // 符号密集的代码片段\n',
    JSON.stringify({ tools: [{ name: 'read_file', parameters: { type: 'object', properties: { path: { type: 'string' } } } }] }),
    'かなカナ한글 mixed ASCII 12345 !@#$%^&*()_+-=[]{}|;:,.<>/?',
    '😀 emoji 与中文混排',
  ];
  for (const sample of samples) assert.equal(estimateTokens(sample), legacy(sample), `sample=${sample.slice(0, 30)}`);

  const message: { role: string; content: string } = { role: 'user', content: '第一版内容'.repeat(50) };
  const first = countMessageTokens([message]);
  assert.equal(first, estimateTokens(message.content));
  message.content = '第二版，更长的内容 with code {}[]();'.repeat(80);
  assert.equal(countMessageTokens([message]), estimateTokens(message.content), 'content 变化必须使缓存失效');

  const withTools: { role: string; content: string | null; tool_calls?: unknown } = {
    role: 'assistant',
    content: null,
    tool_calls: [{ id: 'a', function: { name: 'run', arguments: '{"x":1}' } }],
  };
  assert.equal(countMessageTokens([withTools]), estimateTokens(JSON.stringify(withTools.tool_calls)));
  withTools.tool_calls = [{ id: 'b', function: { name: 'run', arguments: '{"x":2,"long":true}' } }];
  assert.equal(countMessageTokens([withTools]), estimateTokens(JSON.stringify(withTools.tool_calls)), 'tool_calls 引用替换必须使缓存失效');

  const prefix = [
    { role: 'user', content: '共同前缀'.repeat(30) },
    {
      role: 'assistant',
      content: null as string | null,
      tool_calls: [{ id: 'a', type: 'function', function: { name: 'run', arguments: '{"x":1}' } }],
    },
  ];
  const same = prefix.map((item) => ({ ...item }));
  const changed = [prefix[0], { ...prefix[1], tool_calls: [{ id: 'b', type: 'function', function: { name: 'run', arguments: '{}' } }] }];
  assert.equal(sharedPrefixTokens(prefix, same), estimateTokens(prefix[0].content) + estimateTokens(JSON.stringify(prefix[1].tool_calls)));
  assert.equal(sharedPrefixTokens(prefix, changed), estimateTokens(prefix[0].content));
});

test('deterministic input ceiling includes message, tool, image and response framing', () => {
  const payload = {
    messages: [{ role: 'user', content: 'hello', images: ['data:image/png;base64,AAAA'] }],
    tools: [{ name: 'read_file', description: 'read', parameters: { type: 'object' } }],
    responseFormat: { type: 'json_object' },
  };
  const rawBytes =
    Buffer.byteLength(JSON.stringify(payload.messages[0]), 'utf8') +
    Buffer.byteLength(JSON.stringify(payload.tools[0]), 'utf8') +
    Buffer.byteLength(JSON.stringify(payload.responseFormat), 'utf8');
  const bound = deterministicInputTokenUpperBound(payload.messages, payload.tools, payload.responseFormat);
  assert.ok(bound >= rawBytes);
  assert.equal(bound, rawBytes + 128 + 64);
});
