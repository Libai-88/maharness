import assert from 'node:assert/strict';
import { test } from 'node:test';
import { hasPersonaContent } from '../persona-context';

test('空白人设不构成模型上下文', () => {
  assert.equal(hasPersonaContent({ content: '' }), false);
  assert.equal(hasPersonaContent({ content: '   \n\t' }), false);
  assert.equal(hasPersonaContent({ content: '默认人设' }), true);
});
