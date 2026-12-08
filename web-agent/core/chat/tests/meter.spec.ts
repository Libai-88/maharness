import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { meterMessage, withMeter, type MeterState } from '../meter';
import type { LLMMessage, ProviderDef } from '../../../kernel/types';

const provider = { id: 'p', label: 'p', defaultModel: 'm' } as ProviderDef;
const state = (history: LLMMessage[]): MeterState => ({
  turn: 3,
  maxTurns: 8,
  history,
  schemas: [{ name: 'echo', description: 'echo', parameters: { type: 'object' } }],
  provider,
  costUsd: 0.021,
  budgetUsd: 0.5,
  toolCalls: 6,
  startedAt: Date.now() - 134_000,
});
const kernel = (enabled: boolean) => ({
  config: { get: <T>(key: string, fallback?: T): T => (key === 'agent.meter' ? (enabled as T) : (fallback as T)) },
});

describe('meter', () => {
  test('默认关闭时不追加消息，返回原数组', () => {
    const history: LLMMessage[] = [{ role: 'user', content: 'hi' }];
    assert.equal(meterMessage(state(history), kernel(false)), null);
    assert.equal(withMeter(history, state(history), kernel(false)), history);
  });

  test('开启时只给事实：轮次、上下文、花费、工具次数', () => {
    const history: LLMMessage[] = [{ role: 'user', content: 'hi' }];
    const message = meterMessage(state(history), kernel(true));
    assert.ok(message);
    const content = message!.content ?? '';
    assert.match(content, /第 3\/8 轮/);
    assert.match(content, /上下文/);
    assert.match(content, /已花 \$0\.0210 \/ 预算 \$0\.50/);
    assert.match(content, /工具调用 6 次/);
    assert.equal(message!.context?.retention, 'ephemeral');
    assert.equal(message!.context?.source, 'runtime-meter');
  });

  test('追加副本不改原 history', () => {
    const history: LLMMessage[] = [{ role: 'user', content: 'hi' }];
    const sent = withMeter(history, state(history), kernel(true));
    assert.equal(history.length, 1);
    assert.equal(sent.length, 2);
    assert.equal(sent.at(-1)?.context?.source, 'runtime-meter');
  });

  test('force 优先于配置：配置关也能按 profile 开启', () => {
    const history: LLMMessage[] = [{ role: 'user', content: 'hi' }];
    const sent = withMeter(history, state(history), kernel(false), true);
    assert.equal(sent.length, 2);
    assert.match(sent.at(-1)?.content ?? '', /环境状态/);
  });
});
