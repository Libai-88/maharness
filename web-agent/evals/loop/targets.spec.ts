import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseTargets, publicTarget, targetsFromLegacyEnv, type EvalTarget } from './targets';

const base = {
  schemaVersion: 1,
  targets: [
    {
      id: 'spark-fast',
      provider: 'spark',
      baseUrl: 'https://spark.example/v1',
      apiKeyEnv: 'SPARK_KEY',
      model: 'spark-x2.6',
    },
    {
      id: 'gpt-mini',
      provider: 'openai',
      baseUrl: 'https://openai.example/v1/',
      apiKeyEnv: 'OPENAI_KEY',
      model: 'gpt-4o-mini',
      protocol: 'openai',
      inputPrice: 0.15,
      outputPrice: 0.6,
    },
  ],
};

test('loads a target matrix and strips trailing slashes without exposing keys', () => {
  const targets = parseTargets(base, { SPARK_KEY: 'secret-a', OPENAI_KEY: 'secret-b' });
  assert.equal(targets.length, 2);
  const second = targets[1];
  if (!second) throw new Error('缺少第二个目标');
  assert.equal(second.baseUrl, 'https://openai.example/v1');
  assert.equal(second.inputPrice, 0.15);
  const exposed = publicTarget(second);
  assert.equal(exposed.baseUrlHost, 'openai.example');
  assert.equal(JSON.stringify(exposed).includes('secret-b'), false);
});

test('rejects per-target acceptance overrides instead of relaxing a model tier', () => {
  assert.throws(
    () =>
      parseTargets(
        {
          schemaVersion: 1,
          targets: [{ ...base.targets[0], maxCalls: 32 }],
        },
        { SPARK_KEY: 'x' },
      ),
    /验收预算\/判据只能来自任务包/,
  );
  assert.throws(
    () =>
      parseTargets(
        {
          schemaVersion: 1,
          targets: [{ ...base.targets[0], checks: ['only-this-model'] }],
        },
        { SPARK_KEY: 'x' },
      ),
    /验收预算\/判据只能来自任务包/,
  );
  assert.throws(
    () =>
      parseTargets(
        {
          schemaVersion: 1,
          targets: [{ ...base.targets[0], requestTimeoutMs: 600_000 }],
        },
        { SPARK_KEY: 'x' },
      ),
    /验收预算\/判据只能来自任务包/,
  );
});

test('rejects duplicate ids, unknown fields and missing key env names without printing values', () => {
  assert.throws(
    () => parseTargets({ schemaVersion: 1, targets: [base.targets[0], base.targets[0]] }, { SPARK_KEY: 'x' }),
    /target id 重复/,
  );
  assert.throws(() => parseTargets({ schemaVersion: 1, targets: [{ ...base.targets[0], tier: 'small' }] }, { SPARK_KEY: 'x' }), /未知字段/);
  assert.throws(() => parseTargets(base, {}), /SPARK_KEY/);
  assert.throws(() => parseTargets(base, { SPARK_KEY: 'x' }), /OPENAI_KEY/);
});

test('legacy env produces stable target ids', () => {
  const targets = targetsFromLegacyEnv({
    baseUrl: 'https://gateway.example/v1',
    apiKey: 'secret',
    models: ['model-a', 'model-b'],
    provider: 'gateway',
  });
  assert.deepEqual(
    targets.map((target) => target.id),
    ['gateway:model-a', 'gateway:model-b'],
  );
  assert.deepEqual(
    targets.map((target) => target.model),
    ['model-a', 'model-b'],
  );
});

test('targets expose no verification budget fields', () => {
  const targets: EvalTarget[] = parseTargets(base, { SPARK_KEY: 'a', OPENAI_KEY: 'b' });
  for (const target of targets) {
    assert.equal('maxCalls' in target, false);
    assert.equal('timeoutMs' in target, false);
    assert.equal('requestTimeoutMs' in target, false);
    assert.equal('checks' in target, false);
  }
});
