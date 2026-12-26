import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseCliArgs } from '../../scripts/headless-cli';

test('CLI 支持 --prompt/--workspace/--max-turns/--budget/--interactive 与旧别名', () => {
  const args = parseCliArgs([
    'exec',
    '--prompt',
    '更新 README',
    '--model',
    'fixture-model',
    '--provider',
    'fixture-provider',
    '--workspace',
    'ws-1',
    '--max-turns',
    '6',
    '--budget',
    '0.25',
    '--interactive',
  ]);
  assert.equal(args.message, '更新 README');
  assert.equal(args.workspaceId, 'ws-1');
  assert.equal(args.maxTurns, 6);
  assert.equal(args.budgetUsd, 0.25);
  assert.equal(args.interactive, true);

  const legacy = parseCliArgs(['run', '-m', '旧参数', '--model', 'm', '--provider', 'p', '--workspace-id', 'ws-2', '-i']);
  assert.equal(legacy.message, '旧参数');
  assert.equal(legacy.workspaceId, 'ws-2');
  assert.equal(legacy.interactive, true);
});

test('CLI 拒绝非法 --max-turns/--budget 及 --interactive 与 --json 混用', () => {
  assert.throws(() => parseCliArgs(['exec', '-m', 'x', '--model', 'm', '--provider', 'p', '--max-turns', '0']), /1-500/);
  assert.throws(() => parseCliArgs(['exec', '-m', 'x', '--model', 'm', '--provider', 'p', '--max-turns', '1.5']), /1-500/);
  assert.throws(() => parseCliArgs(['exec', '-m', 'x', '--model', 'm', '--provider', 'p', '--budget', '-1']), /正数/);
  assert.throws(() => parseCliArgs(['exec', '-m', 'x', '--model', 'm', '--provider', 'p', '--json', '--interactive']), /不能同时使用/);
});
