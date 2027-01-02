/** 模型配置模块全供应商适配：compatProfile 落库/读回/校验/预览（离线，无需真实模型）。 */
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import type { Kernel } from '../../kernel';
import { Store } from '../db';
import { previewModelCacheProfile, readModels, updateModelProfile } from '../usecases/provider-models';
import type { UsecaseError } from '../usecases/error';

const root = mkdtempSync(join(tmpdir(), 'mh-compat-config-'));
const store = new Store(join(root, 'models.db'));
const preview = {
  profile: {
    family: 'compat-family',
    mechanism: 'automatic',
    hints: {},
    minPrefixTokens: 0,
    ttlOptions: [],
    pricing: { readMultiplier: 1, writeMultipliers: {}, confidence: 'default' },
    usageDialect: 'openai',
  },
  plan: {},
};
const fakeChat = {
  setProviders: () => undefined,
  setPersonas: () => undefined,
  listHints: () => [],
  clearHints: () => [],
  previewProfile: () => preview,
};
const kernel = { plugins: { resolveService: (key: string) => (key === 'service:chat' ? fakeChat : undefined) } } as unknown as Kernel;
const deps = { kernel, store };

after(() => {
  store.close();
  rmSync(root, { recursive: true, force: true });
});

test('compatProfile：落库、读回、预览生效，null 恢复自动推断，非法值 400 且不污染旧值', () => {
  store.upsertProvider({
    id: 'compat-provider',
    label: '兼容网关',
    baseUrl: 'https://example.test/v1',
    apiKey: 'k',
    model: 'custom-model',
    protocol: 'openai',
  });
  store.upsertModel({
    providerId: 'compat-provider',
    modelId: 'custom-model',
    contextWindow: 32000,
    maxOutput: 4096,
    vision: 0,
    tools: 1,
    reasoning: 0,
    priceIn: 1,
    priceOut: 2,
    enabled: 1,
    source: 'pulled',
  });
  const before = readModels(store, 'compat-provider').models[0];
  assert.equal(before.compatProfile, null);

  const updated = updateModelProfile(
    deps,
    'compat-provider',
    { model: 'custom-model' },
    {
      expectedUpdatedAt: before.updatedAt,
      compatProfile: {
        schemaMode: 'minimal',
        toolNameMaxLength: 48,
        maxTokensField: 'max_completion_tokens',
        supportsStreamUsage: true,
        supportsReasoningEffort: true,
        responseFormat: 'none',
      },
    },
  ) as unknown as { ok: boolean; compatProfile: Record<string, unknown>; effectiveCompatProfile: Record<string, unknown> };
  assert.equal(updated.ok, true);
  assert.equal(updated.compatProfile.schemaMode, 'minimal');
  assert.equal(updated.effectiveCompatProfile.source, 'override');
  assert.equal(updated.effectiveCompatProfile.toolNameMaxLength, 48);
  assert.equal(updated.effectiveCompatProfile.supportsStreamUsage, true);

  const afterUpdate = readModels(store, 'compat-provider').models[0];
  assert.equal(afterUpdate.compatProfile?.schemaMode, 'minimal');
  assert.equal(afterUpdate.compatProfile?.toolNameMaxLength, 48);

  assert.throws(
    () =>
      updateModelProfile(
        deps,
        'compat-provider',
        { model: 'custom-model' },
        { expectedUpdatedAt: afterUpdate.updatedAt, compatProfile: { schemaMode: 'invalid' } },
      ),
    (error: UsecaseError) => error.status === 400 && /schemaMode/.test(error.message),
  );
  const still = readModels(store, 'compat-provider').models[0];
  assert.equal(still.compatProfile?.schemaMode, 'minimal');

  const previewed = previewModelCacheProfile(deps, 'compat-provider', { model: 'custom-model' }, { compatProfile: null }) as unknown as {
    compatProfile: unknown;
    effectiveCompatProfile: Record<string, unknown>;
  };
  assert.equal(previewed.compatProfile, null);
  assert.equal(previewed.effectiveCompatProfile.source, 'inferred');
  assert.equal(previewed.effectiveCompatProfile.maxTokensField, 'max_tokens');

  const cleared = updateModelProfile(
    deps,
    'compat-provider',
    { model: 'custom-model' },
    { expectedUpdatedAt: still.updatedAt, compatProfile: null },
  ) as unknown as { compatProfile: unknown; effectiveCompatProfile: Record<string, unknown> };
  assert.equal(cleared.compatProfile, null);
  assert.equal(cleared.effectiveCompatProfile.source, 'inferred');
  assert.equal(readModels(store, 'compat-provider').models[0].compatProfile, null);
});
