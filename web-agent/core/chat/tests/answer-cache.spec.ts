import { test } from 'node:test';
import assert from 'node:assert/strict';
import { answerCacheKey } from '../answer-cache';
import type { LLMMessage, RunOptions } from '../../../kernel/plugin-api';

const provider = { id: 'provider-a' };

function message(role: 'user' | 'assistant' | 'system' | 'tool', content: string, source?: string): LLMMessage {
  return {
    role,
    content,
    ...(source
      ? { context: { id: source, source, scope: 'run' as const, trust: 'reference' as const, retention: 'required' as const } }
      : {}),
  };
}

function opts(overrides: Record<string, unknown> = {}): RunOptions {
  return {
    provider,
    model: 'model-a',
    messages: [],
    traceId: 'trace-a',
    tools: [],
    ...overrides,
  } as unknown as RunOptions;
}

function key(overrides: { q?: string; options?: RunOptions; history?: LLMMessage[]; now?: number; cacheScope?: string }) {
  return answerCacheKey({
    q: overrides.q ?? '请解释一下这个模块的设计',
    provider,
    model: 'model-a',
    systemPrompt: '你是 maharness Agent。',
    opts: overrides.options ?? opts(),
    history: overrides.history ?? [message('user', '请解释一下这个模块的设计')],
    cacheScope: overrides.cacheScope ?? 'session-a',
    now: overrides.now ?? Date.UTC(2026, 11, 14, 10, 0, 0),
  });
}

test('运行时钟只按日期参与隔离，不因秒级时间变化击穿缓存', () => {
  const clockA = message('system', '当前时间：2026-12-14 10:00:00', 'runtime-clock');
  const clockB = message('system', '当前时间：2026-12-14 18:30:00', 'runtime-clock');
  const first = key({
    options: opts({ contextMessages: [clockA, message('user', '【代码风格】保持精简', 'user-persistent:style')] }),
    history: [clockA],
  });
  const sameDay = key({
    options: opts({ contextMessages: [clockB, message('user', '【代码风格】保持精简', 'user-persistent:style')] }),
    history: [clockB],
  });
  const nextDay = key({
    options: opts({ contextMessages: [clockA, message('user', '【代码风格】保持精简', 'user-persistent:style')] }),
    history: [clockA],
    now: Date.UTC(2026, 11, 15, 10, 0, 0),
  });
  assert.equal(first.promptKey, sameDay.promptKey);
  assert.notEqual(first.promptKey, nextDay.promptKey);
});

test('工作区、人设上下文与工具面变化都会换 promptKey', () => {
  const base = key({ options: opts({ authorization: { workspace: 'D:\\work\\a' } } as never) });
  const otherWorkspace = key({ options: opts({ authorization: { workspace: 'D:\\work\\b' } } as never) });
  const persona = key({
    options: opts({ contextMessages: [message('user', '【风格】简洁', 'user-persistent:style')] }),
    history: [message('user', '请解释一下这个模块的设计')],
  });
  const otherPersona = key({
    options: opts({ contextMessages: [message('user', '【风格】详细', 'user-persistent:style')] }),
    history: [message('user', '请解释一下这个模块的设计')],
  });
  const withTool = key({
    options: opts({ tools: [{ name: 'read_file' }] } as never),
    history: [message('user', '请解释一下这个模块的设计')],
  });
  assert.notEqual(base.promptKey, otherWorkspace.promptKey);
  assert.notEqual(base.promptKey, persona.promptKey);
  assert.notEqual(persona.promptKey, otherPersona.promptKey);
  assert.notEqual(base.promptKey, withTool.promptKey);
});

test('工具观察、非运行时系统注入与超长问题只在本会话复用', () => {
  assert.equal(key({ history: [message('user', '请解释一下这个模块的设计')] }).scope, undefined);
  assert.equal(key({ history: [message('user', '请解释一下这个模块的设计'), message('tool', '{"ok":true}')] }).scope, 'session-a');
  assert.equal(
    key({
      history: [message('user', '请解释一下这个模块的设计'), message('system', '插件观察', 'plugin-observation')],
    }).scope,
    'session-a',
  );
  assert.equal(key({ q: `长${'问题'.repeat(1001)}` }).scope, 'session-a');
  assert.equal(key({ history: [message('system', '当前时间：2026-12-14', 'runtime-clock')] }).scope, undefined);
});
