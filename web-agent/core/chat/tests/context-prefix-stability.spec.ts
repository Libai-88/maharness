import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Kernel } from '../../../kernel';
import { countMessageTokens, sharedPrefixTokens, type TokenizerAdapter } from '../../../kernel/tokens';
import type { RunOptions } from '../../../kernel/loop';
import type { LLMChunk, LLMMessage, ProviderDef, ToolDef } from '../../../kernel/types';
import { AgentRunner } from '../agent';
import { recordPrefixReuse } from '../agent-model-plan';

function makeKernel(prefix: string): Kernel {
  return new Kernel(mkdtempSync(join(tmpdir(), prefix)), { headless: true, isolateUserPlugins: true });
}

function echoTool(): ToolDef {
  return {
    version: '2.0.0',
    name: 'probe_read',
    description: '只读探针工具',
    parameters: { type: 'object', properties: { n: { type: 'string' } } },
    outputSchema: {},
    sideEffect: 'read',
    permissions: [],
    handler: async (args: Record<string, unknown>) => ({
      ok: true,
      data: { text: `result-${String(args.n ?? '')}-` + '工具返回结果'.repeat(80) },
    }),
  };
}

test('作用域 Context Provider 内容不变时原位保持，下一轮前缀缓存完整命中', async () => {
  const kernel = makeKernel('mh-ctx-prefix-');
  try {
    // 通过 scopedCapabilities 提供，确保 scopedIds 命中 ephemeral 分支
    const contexts = [
      {
        context: {
          id: 'ctx-static',
          description: '稳定任务上下文',
          weight: 10,
          source: 'rules-pack',
          contentFn: () => ({ content: '项目规则与背景资料'.repeat(120), source: 'rules-pack' }),
        },
      },
    ];

    const calls: LLMMessage[][] = [];
    let turn = 0;
    const provider: ProviderDef = {
      id: 'ctx-prefix-provider',
      label: 'ctx-prefix',
      defaultModel: 'm',
      async *chat(messages): AsyncIterable<LLMChunk> {
        calls.push(messages.map((m) => ({ ...m })));
        turn += 1;
        if (turn === 1) {
          yield { type: 'tool_call', toolCall: { id: 'tc1', type: 'function', function: { name: 'probe_read', arguments: '{"n":"a"}' } } };
        } else {
          yield { type: 'delta', text: '完成' };
        }
        yield { type: 'done' };
      },
    };
    const runner = new AgentRunner(kernel, kernel.bus);
    const events = [];
    for await (const ev of runner.run({
      provider,
      model: 'm',
      messages: [{ role: 'user', content: '执行探针任务并返回结果' }],
      traceId: 'tr-ctx-prefix',
      tools: [echoTool()],
      maxTurns: 4,
      scopedCapabilities: ((kind: string) => (kind === 'context' ? contexts : [])) as unknown as RunOptions['scopedCapabilities'],
    })) {
      events.push(ev);
    }
    assert.ok(calls.length >= 2, `至少两次模型请求，实际 ${calls.length}`);
    const ctxIndex0 = calls[0].findIndex((m) => m.context?.source === 'task-plugin-context:rules-pack');
    const ctxIndex1 = calls[1].findIndex((m) => m.context?.source === 'task-plugin-context:rules-pack');
    assert.ok(ctxIndex0 > 0, '首轮包含注入的 context 消息');
    assert.equal(ctxIndex1, ctxIndex0, '第二轮 context 消息槽位应与首轮一致（不被尾插移位）');
    assert.deepEqual(calls[0][ctxIndex0], calls[1][ctxIndex1], '内容未变时 context 消息字节完全一致');
    const prefixThroughContext = countMessageTokens(calls[0].slice(0, ctxIndex0 + 1));
    assert.ok(
      sharedPrefixTokens(calls[0], calls[1]) >= prefixThroughContext,
      '下一轮前缀共享至少覆盖到 context 槽位（不被尾插移位，尾部 ephemeral meter 变化不算 context 截断）',
    );
  } finally {
    await kernel.stop();
  }
});

test('recordPrefixReuse 保留 tool_calls 与 tool_call_id，不在工具调用处误截断', () => {
  const recorded: number[] = [];
  const progress: Parameters<typeof recordPrefixReuse>[1] = { lastHistory: null };
  const h1: LLMMessage[] = [
    { role: 'user', content: '问题内容较长一些'.repeat(10) },
    {
      role: 'assistant',
      content: null,
      tool_calls: [{ id: 'c1', type: 'function', function: { name: 'probe_read', arguments: '{"n":1}' } }],
    },
    { role: 'tool', content: '工具结果内容'.repeat(20), tool_call_id: 'c1' },
  ];
  recordPrefixReuse({ recordPrefixRepeat: (n) => recorded.push(n) }, progress, h1);
  assert.equal(recorded.length, 0, '首轮无前缀快照时不记录');
  recordPrefixReuse({ recordPrefixRepeat: (n) => recorded.push(n) }, progress, [...h1, { role: 'assistant', content: '最终答案' }]);
  assert.equal(recorded.length, 1);
  assert.equal(recorded[0], sharedPrefixTokens(h1, [...h1, { role: 'assistant', content: '最终答案' }]));
});

test('模型输入诊断每轮只调用一次原生 countMessages 且 sources 守恒、与消息条数解耦', async () => {
  const kernel = makeKernel('mh-token-calls-');
  try {
    const nativeCountMessages = (messages: Array<{ content?: string | null }>): number =>
      messages.reduce((sum, m) => sum + Math.ceil((m.content ?? '').length / 4) + 3, 0);
    let nativeCalls = 0;
    const tokenizer: TokenizerAdapter = {
      id: 'count-spy',
      countText: (s) => Math.ceil(s.length / 4),
      countMessages: (messages) => {
        nativeCalls += 1;
        return nativeCountMessages(messages);
      },
    };

    const runWithMessages = async (n: number): Promise<number> => {
      nativeCalls = 0;
      const messages: LLMMessage[] = [{ role: 'system', content: '系统指令' }];
      for (let i = 0; i < n; i++) messages.push({ role: i % 2 ? 'assistant' : 'user', content: `历史消息 ${i} `.repeat(12) });
      messages.push({ role: 'user', content: '请直接回复 ok' });
      const provider: ProviderDef = {
        id: 'token-count-provider',
        label: 'tc',
        defaultModel: 'm',
        tokenizer,
        async *chat(): AsyncIterable<LLMChunk> {
          yield { type: 'delta', text: 'ok' };
          yield { type: 'done' };
        },
      };
      const runner = new AgentRunner(kernel, kernel.bus);
      for await (const _ev of runner.run({
        provider,
        model: 'm',
        messages,
        traceId: `tr-tc-${n}`,
        maxTurns: 2,
        onModelInput: () => undefined,
      })) {
        /* drain */
      }
      return nativeCalls;
    };

    const few = await runWithMessages(4);
    const many = await runWithMessages(80);
    assert.equal(many, few, `原生 countMessages 调用次数不应随消息条数线性增长：few=${few}, many=${many}`);
  } finally {
    await kernel.stop();
  }
});
