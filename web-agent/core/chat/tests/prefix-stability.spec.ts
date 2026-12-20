import assert from 'node:assert/strict';
import { test } from 'node:test';
import { applyAnthropicCachePlan, lastCacheableBlockIndex } from '../anthropic-cache';
import { personaContextParts } from '../persona-context';
import { routingKeyFor } from '../cache/policy';

test('Anthropic 显式断点：末条消息→工具→system→倒数第二条回看锚点，跳过 thinking/空白块', () => {
  const makeBody = () => ({
    system: 'SYS',
    tools: [{ name: 'a', input_schema: {} }],
    messages: [
      { role: 'user', content: [{ type: 'text', text: '上一问' }] },
      {
        role: 'assistant',
        content: [
          { type: 'thinking', thinking: 'x' },
          { type: 'text', text: '回答' },
        ],
      },
      {
        role: 'user',
        content: [
          { type: 'text', text: '   ' },
          { type: 'tool_result', tool_use_id: 't1', content: '结果' },
        ],
      },
      {
        role: 'user',
        content: [
          { type: 'text', text: '本轮追问' },
          { type: 'thinking', thinking: 'y' },
          { type: 'redacted_thinking', data: 'z' },
        ],
      },
    ],
  });
  const body = makeBody();
  applyAnthropicCachePlan(body as never, { anthropicMode: 'explicit', breakpoints: 4, ttl: '5m' });
  // 最后消息：跳过 thinking/redacted_thinking，打在前面的 text 块
  assert.ok((body.messages[3].content[0] as { cache_control?: unknown }).cache_control);
  assert.equal((body.messages[3].content[1] as { cache_control?: unknown }).cache_control, undefined);
  // 最后工具 + system
  assert.ok((body.tools[0] as { cache_control?: unknown }).cache_control);
  assert.ok(Array.isArray(body.system) && (body.system[0] as { cache_control?: unknown }).cache_control);
  // 倒数第二条消息：跳过空白 text，打在 tool_result 上
  assert.equal((body.messages[2].content[0] as { cache_control?: unknown }).cache_control, undefined);
  assert.ok((body.messages[2].content[1] as { cache_control?: unknown }).cache_control);
  // 预算 3 时不打回看锚点
  const body3 = makeBody();
  applyAnthropicCachePlan(body3 as never, { anthropicMode: 'explicit', breakpoints: 3, ttl: '5m' });
  assert.equal((body3.messages[2].content[1] as { cache_control?: unknown }).cache_control, undefined);
  // 末条消息只有 thinking 块时，不误打在不可缓存块上
  const thinkingOnly = { messages: [{ role: 'assistant', content: [{ type: 'thinking', thinking: 'only' }] }] };
  applyAnthropicCachePlan(thinkingOnly as never, { anthropicMode: 'explicit', breakpoints: 4, ttl: '5m' });
  assert.equal((thinkingOnly.messages[0].content[0] as { cache_control?: unknown }).cache_control, undefined);
  // helper 本身
  assert.equal(
    lastCacheableBlockIndex([
      { type: 'text', text: ' ' },
      { type: 'tool_result', content: '' },
    ]),
    -1,
  );
  assert.equal(lastCacheableBlockIndex([{ type: 'text', text: 'ok' }, { type: 'thinking' }]), 0);
});

test('personaContextParts 拆分常驻人设与条件激活人设', () => {
  const configured = [{ name: '默认人设', content: '你是助手' }];
  const plugins = [
    { id: 'always-rules', name: 'always', content: '常驻规则', priority: 10 },
    { id: 'search-rules', name: 'search', content: '搜索规则', priority: 5 },
  ];
  const parts = personaContextParts(configured, plugins as never, { objective: '帮我搜一下资料', activeTools: [] });
  assert.deepEqual(
    parts.stable.map((message) => message.context?.id),
    ['user-persona:0', 'always-rules'],
  );
  assert.deepEqual(
    parts.activated.map((message) => message.context?.id),
    ['search-rules'],
  );
  const noKeyword = personaContextParts(configured, plugins as never, { objective: '写个函数', activeTools: [] });
  assert.deepEqual(
    noKeyword.activated.map((message) => message.context?.id),
    [],
  );
  assert.deepEqual(noKeyword.stable, parts.stable);
});

test('routingKeyFor 只依赖 provider/model/lineage，不随前缀指纹变化', () => {
  const a = routingKeyFor({ providerId: 'p', model: 'm', lineage: 'session-1' });
  const b = routingKeyFor({ providerId: 'p', model: 'm', lineage: 'session-1' });
  const other = routingKeyFor({ providerId: 'p', model: 'm', lineage: 'session-2' });
  assert.equal(a, b);
  assert.notEqual(a, other);
  assert.match(a, /^mh_[0-9a-f]{32}$/);
});
