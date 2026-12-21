import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import academic from '../index';

describe('学术智能体插件', () => {
  it('技能包存在时注册合并后的学术路由 persona', () => {
    const personas: Array<{ id?: string; content?: string }> = [];
    academic.onLoad({
      register(value: { kind?: string; persona?: { id?: string; content?: string } }) {
        if (value.kind === 'persona' && value.persona) personas.push(value.persona);
      },
      logger: { info() {}, warn() {} },
    } as never);
    assert.equal(personas.length, 1);
    assert.equal(personas[0].id, 'academic-routing');
    assert.match(personas[0].content ?? '', /deep-research/);
    assert.match(personas[0].content ?? '', /paper-reading/);
    assert.match(personas[0].content ?? '', /get_skill_file/);
    assert.match(personas[0].content ?? '', /精确来源定位/);
    assert.match(personas[0].content ?? '', /摘要与全文证据/);
  });
});
