import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { makeBasePrompt } from '../index';

/**
 * 基础运行时提示是「模型对 harness 行为的唯一说明来源」。
 * 这里只锁两件在真实评测里暴露过的事：
 * 1. 恢复语义必须在里面（旧基线里 agent 被问到「为什么重读 / 为什么没重跑」只能现场编）；
 * 2. 它要保持精简——每一行都进每次请求的 system，膨胀直接换成 token 成本。
 */
describe('基础运行时提示', () => {
  const prompt = makeBasePrompt();

  test('写明与内核一致的恢复语义', () => {
    assert.match(prompt, /恢复账本/);
    assert.match(prompt, /只读/);
    assert.match(prompt, /重新观察/);
    assert.match(prompt, /不要自行重试/);
  });

  test('恢复语义与内核判定方向一致：只读不进账本', () => {
    // 与 kernel/tool-contract.ts 的 shouldJournalToolEffect 保持同一句话术，
    // 否则模型会把「读文件」当成可回放操作，恢复时复用旧内容。
    assert.match(prompt, /只读[^。]*不进恢复账本/);
    assert.match(prompt, /有副作用的调用[^。]*进恢复账本/);
  });

  test('写明按需视图工具的存在与发现路径', () => {
    assert.match(prompt, /present_view/);
    assert.match(prompt, /manage_tools[^。]*view/);
  });

  test('保持精简：整段不超过 1000 字符', () => {
    assert.ok(prompt.length <= 1000, `基础提示 ${prompt.length} 字符，超出预算`);
  });
});
