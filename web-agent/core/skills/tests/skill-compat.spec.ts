/** 技能模块跨模型适配：名称宽松解析、跨语言意图词表（纯离线）。 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createSkillService, normalizeSkillKey } from '../service';
import { scoreSkillEntries } from '../router';
import type { SkillEntry } from '../scan';

function fakeEntry(name: string, description: string): SkillEntry {
  return { name, description, source: 'builtin', dir: '.', bodyChars: 10 };
}

test('技能名归一化兼容大小写、空格与分隔符差异', () => {
  assert.equal(normalizeSkillKey('Academic Paper'), 'academic-paper');
  assert.equal(normalizeSkillKey('academic_paper'), 'academic-paper');
  assert.equal(normalizeSkillKey(' 插件.写作 '), '插件-写作');
  const skill = fakeEntry('academic-paper', '论文写作');
  const scan = () => ({ at: 1, root: '.', index: new Map([[skill.name, { entry: skill, shadows: [] }]]) });
  const service = createSkillService(scan as never);
  assert.equal(service.entryOf('academic_paper')?.name, 'academic-paper');
  assert.equal(service.entryOf('Academic Paper')?.name, 'academic-paper');
  assert.equal(service.entryOf('academic')?.name, 'academic-paper');
  const missing = service.get('academic-papers');
  assert.equal(missing.ok, false);
  assert.match(missing.error ?? '', /你是不是想用: academic-paper/);
});

test('技能路由中文提问可命中英文技能名/描述，并保持伪触发否决', () => {
  const entries = [
    { name: 'academic-paper', description: 'Write an academic paper with literature review', triggers: ['论文写作'] },
    { name: 'plugin-authoring', description: 'Build a plugin', triggers: ['写插件'] },
  ];
  const ranked = scoreSkillEntries(entries, '帮我把这篇论文的文献综述写一下');
  assert.equal(ranked[0]?.name, 'academic-paper');
  const negative = scoreSkillEntries(entries, '不要插件，只要论文');
  const plugin = negative.find((item) => item.name === 'plugin-authoring');
  assert.ok((plugin?.score ?? 0) < (negative[0]?.score ?? 0));
});
