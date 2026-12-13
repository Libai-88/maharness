import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { toHistorySearchHit } from '../run/history-search';

describe('运行历史搜索命中', () => {
  test('保留完整消息字段，content 超长时截断并标记', () => {
    const content = 'x'.repeat(4001);
    const hit = toHistorySearchHit({
      message_id: 'message-1',
      message: JSON.stringify({ role: 'assistant', content, context: { trust: 'reference' } }),
    });
    assert.equal(hit.id, 'message-1');
    assert.equal(hit.role, 'assistant');
    assert.equal(hit.content.length, 4000);
    assert.equal(hit.truncated, true);
    assert.equal(hit.context?.trust, 'reference');
  });

  test('短内容不截断', () => {
    const hit = toHistorySearchHit({ message_id: 'message-2', message: JSON.stringify({ role: 'user', content: '短消息' }) });
    assert.equal(hit.content, '短消息');
    assert.equal(hit.truncated, false);
  });
});
