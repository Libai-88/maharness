import { describe, expect, it } from 'vitest';
import type { MemoryEmbeddingViewWire } from '@/generated/contracts';
import type { EmbeddingDraft } from '@/components/settings/memory/memory-embedding-draft';
import { embeddingDraftOf, embeddingPatchOfDraft, embeddingSliceOf } from '@/components/settings/memory/memory-embedding-draft';

const baseView: MemoryEmbeddingViewWire = {
  enabled: false,
  baseUrl: '',
  model: '',
  apiKeyEnv: 'EMBEDDING_API_KEY',
  apiKeyRef: '',
  apiKeySource: 'none',
  timeoutMs: 30000,
  dimensions: 0,
  batchSize: 4,
  maxTokensPerMonth: 1000000,
  maxCostPerMonthUsd: 0,
  pricePerMillionTokens: 0,
  source: 'none',
  status: 'disabled',
  usage: {
    period: '2026-12',
    tokens: 0,
    calls: 0,
    failures: 0,
    budgetDenied: 0,
    estimatedCostUsd: 0,
    updatedAt: 1,
  },
  budget: { tokensUsed: 0, tokensLimit: 1000000, tokensRemaining: 1000000, costUsed: 0, costLimit: 0, costRemaining: 0, usedPercent: 0 },
};

function draft(patch: Partial<EmbeddingDraft> = {}): EmbeddingDraft {
  return { ...embeddingDraftOf(embeddingSliceOf(baseView)), ...patch };
}

describe('记忆治理 · 本地 Embedding 草稿校验', () => {
  it('保留禁用态的最小配置并规范化可保存字段', () => {
    expect(embeddingPatchOfDraft(draft())).toEqual({
      enabled: false,
      baseUrl: '',
      model: '',
      apiKeyEnv: 'EMBEDDING_API_KEY',
      timeoutMs: 30000,
      dimensions: 0,
      batchSize: 4,
      maxTokensPerMonth: 1000000,
      maxCostPerMonthUsd: 0,
      pricePerMillionTokens: 0,
    });
    const enabled = draft({
      enabled: true,
      baseUrl: ' http://127.0.0.1:11434/v1/// ',
      model: ' nomic-embed-text ',
      apiKeyEnv: 'LOCAL_EMBED_KEY',
      timeoutMs: '120000',
      dimensions: '768',
      batchSize: '16',
      maxTokensPerMonth: '500000',
      maxCostPerMonthUsd: '1.5',
      pricePerMillionTokens: '0.13',
    });
    expect(embeddingPatchOfDraft(enabled)).toMatchObject({
      enabled: true,
      baseUrl: 'http://127.0.0.1:11434/v1',
      model: 'nomic-embed-text',
      apiKeyEnv: 'LOCAL_EMBED_KEY',
      timeoutMs: 120000,
      dimensions: 768,
      batchSize: 16,
      maxTokensPerMonth: 500000,
      maxCostPerMonthUsd: 1.5,
      pricePerMillionTokens: 0.13,
    });
  });

  it('启用时必须填写服务地址与模型，且拒绝非法 URL 与内嵌凭据', () => {
    expect(embeddingPatchOfDraft(draft({ enabled: true, baseUrl: 'http://127.0.0.1:11434/v1' }))).toBe(
      '启用前需要填写 Embedding 服务地址与模型名',
    );
    expect(embeddingPatchOfDraft(draft({ enabled: true, baseUrl: '', model: 'm' }))).toBe('启用前需要填写 Embedding 服务地址与模型名');
    expect(embeddingPatchOfDraft(draft({ baseUrl: 'ftp://127.0.0.1/v1' }))).toBe('Embedding 服务地址只支持 http 或 https');
    expect(embeddingPatchOfDraft(draft({ baseUrl: 'not a url' }))).toBe('Embedding 服务地址必须是合法的 http(s) URL');
    expect(embeddingPatchOfDraft(draft({ baseUrl: 'http://user:pass@127.0.0.1:11434/v1' }))).toBe(
      'Embedding 服务地址不能内嵌账号密码，密钥请存入本机加密保管库或环境变量',
    );
  });

  it('校验环境变量名、模型长度与数值边界', () => {
    expect(embeddingPatchOfDraft(draft({ apiKeyEnv: 'bad-env' }))).toBe('API Key 环境变量名需为大写字母、数字、下划线且以字母开头');
    expect(embeddingPatchOfDraft(draft({ apiKey: 'sk-too-long'.repeat(400) }))).toBe('API Key 不能超过 4096 字');
    expect(embeddingPatchOfDraft(draft({ apiKey: '  sk-once  ' }))).toMatchObject({ apiKey: 'sk-once' });
    expect(embeddingPatchOfDraft(draft())).not.toHaveProperty('apiKey');
    expect(embeddingDraftOf(embeddingSliceOf({ ...baseView, apiKeyRef: 'memory.embedding.apiKey', apiKeySource: 'vault' }))).toMatchObject({
      apiKey: '',
    });
    expect(embeddingPatchOfDraft(draft({ apiKeyEnv: '' }))).toMatchObject({ apiKeyEnv: '' });
    expect(embeddingPatchOfDraft(draft({ model: 'x'.repeat(121) }))).toBe('Embedding 模型名不能超过 120 字');
    expect(embeddingPatchOfDraft(draft({ timeoutMs: '999' }))).toBe('超时时间（毫秒）需为 1000 到 120000 的整数');
    expect(embeddingPatchOfDraft(draft({ dimensions: '-1' }))).toBe('向量维度需为 0 到 16384 的整数');
    expect(embeddingPatchOfDraft(draft({ batchSize: '17' }))).toBe('批大小需为 1 到 16 的整数');
    expect(embeddingPatchOfDraft(draft({ maxTokensPerMonth: '1.5' }))).toBe('月度 token 预算需为 0 到 1000000000 的整数');
    expect(embeddingPatchOfDraft(draft({ maxCostPerMonthUsd: '-0.1' }))).toBe('月度成本预算需在 0 到 1000000 之间');
    expect(embeddingPatchOfDraft(draft({ pricePerMillionTokens: '100001' }))).toBe('每百万 token 单价需在 0 到 100000 之间');
  });

  it('从视图切片只保留配置字段，用量变化不覆盖尚未保存的草稿', () => {
    const view = {
      ...baseView,
      usage: { ...baseView.usage, tokens: 42 },
      budget: { ...baseView.budget, tokensUsed: 42 },
    };
    const slice = embeddingSliceOf(view);
    expect(JSON.stringify(slice)).not.toContain('usage');
    expect(JSON.stringify(slice)).not.toContain('tokensUsed');
    expect(Object.keys(slice).sort()).toEqual(
      [
        'apiKeyEnv',
        'apiKeyRef',
        'apiKeySource',
        'baseUrl',
        'batchSize',
        'dimensions',
        'enabled',
        'maxCostPerMonthUsd',
        'maxTokensPerMonth',
        'model',
        'pricePerMillionTokens',
        'timeoutMs',
      ].sort(),
    );
  });
});
