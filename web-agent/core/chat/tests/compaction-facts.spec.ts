import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { assessFactRetention, buildFactAnchorBlock, enforceFactPreservation, extractKeyFacts } from '../compact-facts';

const samples = JSON.parse(readFileSync(join(import.meta.dirname, 'fixtures', 'compaction-facts-samples.json'), 'utf8')) as Array<{
  name: string;
  constraints: string[];
}>;

test('关键事实抽取覆盖硬约束、数值端口、路径与决策，且过滤寒暄噪音', () => {
  const facts = extractKeyFacts([
    { role: 'user', content: '你好呀。\n严禁修改 dist 目录，端口必须固定 3000。' },
    { role: 'assistant', content: '好的。最终决定采用 PostgreSQL 16。' },
  ]);
  assert.ok(facts.some((f) => f.includes('严禁修改 dist')));
  assert.ok(facts.some((f) => f.includes('PostgreSQL 16')));
  assert.ok(!facts.some((f) => f === '你好呀'));
});

test('14+ 场景：LLM 摘要遗漏事实时补丁回填后覆盖率达 100%，且重复执行幂等', () => {
  assert.ok(samples.length >= 14);
  for (const sample of samples) {
    const messages = [
      { role: 'system', content: '你是研发助手' },
      ...sample.constraints.map((content) => ({ role: 'user', content })),
      { role: 'assistant', content: '我已经记住这些要求，后续会严格照做。' },
      ...Array.from({ length: 40 }, (_, i) => ({
        role: 'assistant',
        content: `中间讨论第 ${i} 步的普通实现细节，与核心约束无关，只是用来撑大上下文。`,
      })),
      ...sample.constraints.map((content, idx) => ({ role: 'user', content: idx === 0 ? content : `补充确认：${content}` })),
    ];
    const sloppySummary = `【历史摘要】\n用户与助手讨论了一个软件实现任务，涉及若干技术细节和配置，双方达成一致继续推进。`;
    const result = enforceFactPreservation(sloppySummary, messages);
    assert.equal(
      result.rateAfter,
      1,
      `${sample.name} 补丁后覆盖率应为 100%，缺失=${JSON.stringify(assessFactRetention(extractKeyFacts(messages), result.text).missing)}`,
    );
    assert.ok(result.factsTotal >= sample.constraints.length - 1, `${sample.name} 至少提取到主要事实`);

    const second = enforceFactPreservation(result.text, messages);
    assert.equal(second.factsPatched, 0, `${sample.name} 第二次执行不应再产生补丁`);
    assert.equal(second.text, result.text, `${sample.name} 幂等输出必须完全一致`);
    assert.equal((result.text.match(/【关键事实保全】/g) ?? []).length, 1);
  }
});

test('覆盖判定不把缺失的数字端口号误判为已覆盖', () => {
  const report = assessFactRetention(['后端服务端口固定为 3425'], '后端服务端口已经配置好了。');
  assert.equal(report.rate, 0);
  assert.equal(report.missing.length, 1);
});

test('truncate 锚点块受字符预算硬约束且优先保留高优先级硬约束', () => {
  const messages = [
    ...samples.flatMap((s) => s.constraints.map((content) => ({ role: 'user', content }))),
    { role: 'user', content: '另外严禁删除生产数据库，必须先备份！' },
  ];
  const block = buildFactAnchorBlock(messages, 360);
  assert.ok(block.length <= 360);
  assert.ok(block.includes('【关键事实保全】'));
  assert.ok(block.includes('严禁'));
});

test('已有补丁段与新摘要合并时不重复堆叠旧事实', () => {
  const src = [{ role: 'user', content: '禁止在生产环境直接运行 npm audit fix --force。' }];
  const first = enforceFactPreservation('摘要', src);
  const combined = enforceFactPreservation(`${first.text}\n新增的普通摘要内容`, src);
  assert.equal((combined.text.match(/禁止在生产环境/g) ?? []).length, 1);
  assert.equal(combined.rateAfter, 1);
});
