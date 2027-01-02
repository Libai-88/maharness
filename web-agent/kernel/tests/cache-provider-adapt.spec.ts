/** L1 语义缓存：向量维度切换或向量未命中时回退精确/文本相似度，不饿死存量文本缓存。 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Cache } from '../cache';

test('L1 换 embedding 模型导致维度不一致：精确问题命中且回退 Dice 文本匹配', async () => {
  const cache = new Cache(async () => [1, 0]);
  const question = '本地语义缓存避免更换向量模型后一直未命中的原理是什么';
  await cache.l1Set(question, '答案：文本相似度回退仍然可以命中缓存。', 'pk');

  cache.setEmbeddingFn(async () => [1, 0, 0]);
  const exact = await cache.l1Get(question, 'pk');
  assert.equal(exact.hit, true);
  assert.equal(exact.meta?.match, 'exact');

  const near = await cache.l1Get(`${question}呢`, 'pk');
  assert.equal(near.hit, true);
  assert.ok(near.meta?.match === 'exact' || near.meta?.match === 'dice');
});

test('L1 向量维度一致且语义命中时仍优先走向量匹配', async () => {
  const cache = new Cache(async () => [1, 0]);
  const question = '插件系统热重载机制的原理是什么';
  await cache.l1Set(question, '答案：通过事件总线监听文件变化并安全重载。', 'pk');
  cache.setEmbeddingFn(async () => [1, 0]);
  const hit = await cache.l1Get('插件系统热重载机制的原理有哪些', 'pk');
  assert.equal(hit.hit, true);
  assert.equal(hit.meta?.match, 'vector');
});
