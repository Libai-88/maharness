import { describe, expect, it } from 'vitest';
import { resolveSessionModel } from '../modelSelection';

const models = [
  { provider: 'design', model: 'design-model' },
  { provider: 'design', model: 'design-model-v2' },
  { provider: 'other', model: 'other-model' },
];

describe('resolveSessionModel', () => {
  it('优先保持会话当前模型', () => {
    expect(resolveSessionModel({ provider: 'design', model: 'design-model-v2' }, models)).toEqual({
      provider: 'design',
      model: 'design-model-v2',
    });
  });

  it('模型失效时退到同一 Provider 的可用模型', () => {
    expect(resolveSessionModel({ provider: 'design', model: 'removed-model' }, models)).toEqual({
      provider: 'design',
      model: 'design-model',
    });
  });

  it('Provider 已删除时退到全局第一个模型，不沿用上一个会话', () => {
    expect(resolveSessionModel({ provider: 'ghost', model: 'ghost-model' }, models)).toEqual({
      provider: 'design',
      model: 'design-model',
    });
  });

  it('没有当前会话或没有可用模型时返回空', () => {
    expect(resolveSessionModel(undefined, models)).toBeNull();
    expect(resolveSessionModel({ provider: 'design', model: 'design-model' }, [])).toBeNull();
  });
});
