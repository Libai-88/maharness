import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { countChangedLines, parseCandidate, validateCandidate } from './optimizer';

const seed = ['---', 'name: demo', 'description: demo', '---', '步骤一', '步骤二', '步骤三'].join('\n');

describe('skill-train optimizer', () => {
  test('解析带围栏与不带围栏的候选', () => {
    const fenced = parseCandidate('```json\n{"skill":"abc","reason":"r"}\n```');
    assert.equal(fenced?.skill, 'abc');
    const bare = parseCandidate('前缀 {"skill":"x"} 后缀');
    assert.equal(bare?.skill, 'x');
    assert.equal(parseCandidate('no json'), undefined);
  });

  test('有界编辑计数与校验', () => {
    assert.equal(countChangedLines('a\nb', 'a\nc'), 2);
    const ok = validateCandidate({ before: seed, after: seed.replace('步骤二', '步骤二（先核对）') });
    assert.equal(ok.ok, true);
    assert.equal(ok.changedLines, 2);
    const tooMany = validateCandidate({ before: seed, after: `${seed}\n新行1\n新行2\n新行3\n新行4\n新行5\n新行6\n新行7` });
    assert.equal(tooMany.ok, false);
    assert.match(tooMany.reason ?? '', /超过上限/);
  });

  test('改 name 或超 token 上限会被拒绝', () => {
    assert.equal(validateCandidate({ before: seed, after: seed.replace('name: demo', 'name: hacked') }).ok, false);
    assert.equal(validateCandidate({ before: seed, after: `${seed}\n${'长'.repeat(10_000)}`, maxTokens: 100 }).ok, false);
  });
});
