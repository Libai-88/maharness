import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { createHistoryEditTool, withHistoryEdit } from '../history-edit';
import { createToolCatalog } from '../../../kernel/tool-discovery';
import type { LLMMessage, ToolDef } from '../../../kernel/types';

const history = (): LLMMessage[] => [
  { role: 'system', content: 'system' },
  { role: 'user', content: '第一问' },
  { role: 'assistant', content: null, tool_calls: [{ id: 'c1', type: 'function', function: { name: 'read_file', arguments: '{}' } }] },
  { role: 'tool', tool_call_id: 'c1', content: '很长的工具结果 '.repeat(80) },
  { role: 'assistant', content: '中间答复 '.repeat(100) },
  { role: 'user', content: '最后一问' },
];

describe('history_edit', () => {
  test('list 返回当前索引与可编辑信息', async () => {
    const tool = createHistoryEditTool(history());
    const result = await tool.handler({ action: 'list' }, {} as never);
    assert.equal(result.ok, true);
    const data = result.data as { messages: { index: number; pinned: boolean }[] };
    assert.equal(data.messages.length, 6);
    assert.equal(data.messages[3]!.index, 3);
  });

  test('pin 把消息标为 required；forget 只清空可编辑内容', async () => {
    const messages = history();
    const tool = createHistoryEditTool(messages);
    assert.equal((await tool.handler({ action: 'pin', indices: [1] }, {} as never)).ok, true);
    assert.equal(messages[1]!.context?.retention, 'required');

    const forgotten = await tool.handler({ action: 'forget', indices: [3] }, {} as never);
    assert.equal(forgotten.ok, true);
    assert.match(messages[3]!.content ?? '', /已遗忘/);
    assert.equal(messages[3]!.tool_call_id, 'c1', '保留 tool 协议壳');
  });

  test('system / 最后一条用户消息 / 带 tool_calls 的 assistant 不可编辑', async () => {
    const messages = history();
    const tool = createHistoryEditTool(messages);
    const result = await tool.handler({ action: 'forget', indices: [0, 2, 5] }, {} as never);
    const skipped = (result.data as { skipped: { index: number }[] }).skipped;
    assert.deepEqual(
      skipped.map((item) => item.index),
      [0, 2, 5],
    );
    assert.equal(messages[5]!.content, '最后一问');
  });

  test('replace 保留工具协议壳，restore 恢复被改写正文', async () => {
    const messages = history();
    const tool = createHistoryEditTool(messages);
    const result = await tool.handler({ action: 'replace', indices: [1, 2, 3], content: '模型自己的摘要' }, {} as never);
    assert.equal(result.ok, true);
    assert.equal(messages[1]!.content, '模型自己的摘要');
    assert.equal(messages[2]!.content, '模型自己的摘要');
    assert.equal(messages[2]!.tool_calls?.[0]?.id, 'c1');
    assert.equal(messages[3]!.tool_call_id, 'c1');

    const restored = await tool.handler({ action: 'restore', indices: [1, 2, 3] }, {} as never);
    assert.equal(restored.ok, true);
    assert.equal(messages[1]!.content, '第一问');
    assert.equal(messages[3]!.tool_call_id, 'c1');
    assert.match(messages[3]!.content ?? '', /很长的工具结果/);
  });

  test('drop 把 assistant tool_calls 与同组 tool 结果整组删除', async () => {
    const messages = history();
    const tool = createHistoryEditTool(messages);
    const result = await tool.handler({ action: 'drop', indices: [2] }, {} as never);
    assert.equal(result.ok, true);
    assert.deepEqual((result.data as { removed: number[] }).removed, [2, 3]);
    assert.equal(messages.length, 4);
    assert.equal(
      messages.some((message) => message.role === 'tool'),
      false,
    );
    assert.equal(messages.at(-1)?.content, '最后一问');
  });

  test('drop 保护 system、最后一条 user 和 required', async () => {
    const messages = history();
    const tool = createHistoryEditTool(messages);
    await tool.handler({ action: 'pin', indices: [1] }, {} as never);
    const result = await tool.handler({ action: 'drop', indices: [0, 1, 5] }, {} as never);
    const skipped = (result.data as { skipped: { index: number }[] }).skipped;
    assert.deepEqual(
      skipped.map((item) => item.index),
      [0, 1, 5],
    );
    assert.equal(messages.length, 6);
  });

  test('forget 后 restore 可取回原文；replace 缺少 content 时报错', async () => {
    const messages = history();
    const tool = createHistoryEditTool(messages);
    await tool.handler({ action: 'forget', indices: [3] }, {} as never);
    assert.match(messages[3]!.content ?? '', /已遗忘/);
    await tool.handler({ action: 'restore', indices: [3] }, {} as never);
    assert.match(messages[3]!.content ?? '', /很长的工具结果/);

    const missing = await tool.handler({ action: 'replace', indices: [3] }, {} as never);
    assert.equal(missing.ok, false);
  });

  test('不在小目录里自动加载，必须按需启用', () => {
    const tiny = {
      version: '1',
      permissions: [],
      sideEffect: 'read',
      outputSchema: {},
      name: 'read_file',
      description: 'read',
      parameters: {},
      handler: () => ({ ok: true }),
    } as unknown as ToolDef;
    const active = createToolCatalog([tiny, createHistoryEditTool(history())], [], 100_000);
    assert.equal(
      active.some((tool) => tool.name === 'history_edit'),
      false,
    );
    assert.equal(
      active.some((tool) => tool.name === 'read_file'),
      true,
    );
  });

  test('开关关闭时完全不挂载', () => {
    const tiny = {
      version: '1',
      permissions: [],
      sideEffect: 'read',
      outputSchema: {},
      name: 'read_file',
      description: 'read',
      parameters: {},
      handler: () => ({ ok: true }),
    } as unknown as ToolDef;
    assert.deepEqual(
      withHistoryEdit([tiny], history(), false).map((tool) => tool.name),
      ['read_file'],
    );
  });
});
