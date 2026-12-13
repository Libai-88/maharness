import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { HARNESS_PROFILES, profileSettings, resolveHarnessProfile } from '../profile';

const config = (values: Record<string, unknown>) => ({
  get: <T>(key: string, fallback?: T): T => (key in values ? (values[key] as T) : (fallback as T)),
});

describe('harness profile', () => {
  test('缺省和未知值都回落到 guided，避免配置拼写错误切到实验档', () => {
    assert.equal(resolveHarnessProfile(undefined).id, 'guided');
    assert.equal(resolveHarnessProfile('').id, 'guided');
    assert.equal(resolveHarnessProfile('freehand-ish').id, 'guided');
  });

  test('guided 保持旧默认：30 轮、按需工具目录、meter/history_edit 关', () => {
    assert.deepEqual(HARNESS_PROFILES.guided, {
      id: 'guided',
      maxTurns: 30,
      toolCatalog: 'auto',
      historyEdit: 'off',
      contextPolicy: 'threshold',
      resultTool: 'always',
      meter: false,
    });
  });

  test('freehand 只改模型面：200 轮、直接暴露工具、history_edit 懒加载、meter 开', () => {
    assert.deepEqual(HARNESS_PROFILES.freehand, {
      id: 'freehand',
      maxTurns: 200,
      toolCatalog: 'none',
      historyEdit: 'lazy',
      historyEditAt: 2,
      contextPolicy: 'model',
      resultTool: 'lazy',
      meter: true,
    });
  });

  test('显式 maxTurns / 配置优先，profile 只补缺省', () => {
    assert.equal(profileSettings({ harnessProfile: 'freehand' }, config({})).maxTurns, 200);
    assert.equal(profileSettings({ harnessProfile: 'freehand', maxTurns: 7 }, config({})).maxTurns, 7);
    assert.equal(profileSettings({ harnessProfile: 'freehand' }, config({ 'agent.maxTurns': 12 })).maxTurns, 12);
  });

  test('freehand 在 runId 存在时也不建工具目录；首轮不挂 history_edit，第二条起挂', () => {
    const settings = profileSettings({ harnessProfile: 'freehand', runId: 'r1', messages: { length: 1 } }, config({}));
    assert.equal(settings.useCatalog, false);
    assert.equal(settings.meterForce, true);
    assert.equal(settings.historyEdit, false);
    assert.equal(profileSettings({ harnessProfile: 'freehand', messages: { length: 2 } }, config({})).historyEdit, true);
    assert.equal(profileSettings({ harnessProfile: 'freehand' }, config({ 'agent.historyEdit': false })).historyEdit, false);
  });

  test('freehand 第二条起挂 history_edit；显式 on 可强制提前挂载', () => {
    const long = profileSettings({ harnessProfile: 'freehand', messages: { length: 6 } }, config({}));
    assert.equal(long.historyEdit, true);
    const forced = profileSettings({ harnessProfile: 'freehand', messages: { length: 1 } }, config({ 'agent.historyEdit': true }));
    assert.equal(forced.historyEdit, true);
  });
});
