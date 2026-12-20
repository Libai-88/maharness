import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CacheEpochTracker, computePrefixComponents } from '../cache/prefix';
import type { LLMMessage, ToolDef } from '../../../kernel/plugin-api';

const tool = (name: string, description = 'd'): Pick<ToolDef, 'name' | 'description' | 'parameters'> => ({
  name,
  description,
  parameters: { type: 'object' },
});

const messages = (context: string, question = '问题'): LLMMessage[] => [
  { role: 'system', content: 'SYS' },
  {
    role: 'user',
    content: context,
    context: { id: 'persona', source: 'plugin-persona', scope: 'run', trust: 'core', retention: 'required' },
  },
  { role: 'user', content: question },
];

test('changeReason 按首个变化组件归因：system → tools → context → 其余 prefix-change', () => {
  const tracker = new CacheEpochTracker();
  const base = {
    lineage: 'lineage-1',
    sessionKey: 'session-1',
    routeKey: 'deepseek|deepseek-chat',
  };
  const components = (system: string, tools: ReturnType<typeof tool>[], context: string, question = '问题') =>
    computePrefixComponents({ system, tools, messages: messages(context, question), anchor: `${context}\n${question}` });
  const fp = (components: ReturnType<typeof computePrefixComponents>) => JSON.stringify(components);

  const c0 = components('SYS', [tool('a')], '规则A');
  const first = tracker.observe({ ...base, fingerprint: fp(c0), components: c0 });
  assert.equal(first.changeReason, 'initial');

  const same = tracker.observe({ ...base, fingerprint: fp(c0), components: c0 });
  assert.equal(same.changed, false);
  assert.equal(same.changeReason, '');

  const c1 = components('SYS2', [tool('a')], '规则A');
  assert.equal(tracker.observe({ ...base, fingerprint: fp(c1), components: c1 }).changeReason, 'system-changed');

  const c2 = components('SYS2', [tool('a', 'd2')], '规则A');
  assert.equal(tracker.observe({ ...base, fingerprint: fp(c2), components: c2 }).changeReason, 'tools-changed');

  const c3 = components('SYS2', [tool('a', 'd2')], '规则B');
  assert.equal(tracker.observe({ ...base, fingerprint: fp(c3), components: c3 }).changeReason, 'context-changed');

  const c4 = components('SYS2', [tool('a', 'd2')], '规则B', '新问题');
  assert.equal(tracker.observe({ ...base, fingerprint: fp(c4), components: c4 }).changeReason, 'prefix-change');

  // 显式 hint 优先于组件归因；线路切换仍走 model-switch
  assert.equal(tracker.observe({ ...base, fingerprint: 'custom', hintReason: 'compaction' }).changeReason, 'compaction');
  assert.equal(tracker.observe({ ...base, routeKey: 'deepseek|deepseek-reasoner', fingerprint: 'route-2' }).changeReason, 'model-switch');
});
