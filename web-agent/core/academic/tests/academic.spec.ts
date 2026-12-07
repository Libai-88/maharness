import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import academic from '../index';

describe('学术智能体插件', () => {
  it('技能包存在时注册合并后的学术路由 persona', () => {
    const personas: any[] = [];
    academic.onLoad({
      register(value: any) {
        if (value.kind === 'persona') personas.push(value.persona);
      },
      logger: { info() {}, warn() {} },
    } as never);
    assert.equal(personas.length, 1);
    assert.equal(personas[0].id, 'academic-routing');
    assert.match(personas[0].content, /deep-research/);
    assert.match(personas[0].content, /paper-reading/);
    assert.match(personas[0].content, /get_skill_file/);
  });
});
