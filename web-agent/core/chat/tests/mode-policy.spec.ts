import assert from 'node:assert/strict';
import { test } from 'node:test';
import { effectiveApproval, maxTurnsOf, modeFromLegacy, resolveAgentMode, toolAllowedByMode, toolGroup } from '../mode-policy';
import { resolveToolPath } from '../../tools-fs/sdk';
import { resolve } from 'node:path';

test('三档模式展开为稳定的策略快照', () => {
  const minimal = resolveAgentMode('minimal');
  assert.equal(minimal.surface.toolScope, 'shell');
  assert.equal(minimal.surface.personas, false);
  assert.equal(minimal.surface.rules, false);
  assert.equal(minimal.surface.taskPlugins, false);
  assert.equal(minimal.budget.maxTurns, 200);
  assert.equal(minimal.access.approval, 'guarded');

  const standard = resolveAgentMode('standard');
  assert.equal(standard.surface.toolCatalog, 'auto');
  assert.equal(standard.surface.personas, true);
  assert.equal(standard.surface.rules, true);
  assert.equal(standard.surface.taskPlugins, true);
  assert.equal(standard.budget.maxTurns, 30);

  const full = resolveAgentMode('full');
  assert.equal(full.surface.profile, 'standard');
  assert.equal(full.access.approval, 'unrestricted');
  assert.equal(full.access.permissionProfile, 'developer');
  assert.equal(full.budget.maxTurns, 200);
});

test('旧档位只映射到 minimal / standard，未知值回落 standard', () => {
  assert.equal(modeFromLegacy('freehand'), 'minimal');
  assert.equal(modeFromLegacy('guided'), 'standard');
  assert.equal(modeFromLegacy('unknown'), 'standard');
  assert.equal(resolveAgentMode(undefined, 'freehand').id, 'minimal');
  assert.equal(resolveAgentMode(undefined, 'guided').id, 'standard');
  assert.equal(resolveAgentMode('bogus').id, 'standard');
});

test('full 之外即使快照被篡改也不会提权', () => {
  assert.equal(effectiveApproval({ agentMode: 'standard' }), 'guarded');
  assert.equal(effectiveApproval({ agentMode: 'full' }), 'unrestricted');
  const forged = { ...resolveAgentMode('standard'), access: { ...resolveAgentMode('standard').access, approval: 'unrestricted' as const } };
  assert.equal(effectiveApproval({ agentMode: 'standard', modeSnapshot: forged }), 'guarded');
  assert.equal(maxTurnsOf({ agentMode: 'minimal' }), 200);
});

test('工具分组按显式标注与权限推导，极简只保留 shell', () => {
  const shell = { name: 'powershell_execute', permissions: ['process' as const], group: 'shell' as const, sideEffect: 'read' as const };
  const read = { name: 'read_file', permissions: ['workspace.read' as const], sideEffect: 'read' as const };
  const network = { name: 'web_fetch', permissions: ['network' as const], sideEffect: 'read' as const };
  assert.equal(toolGroup(shell), 'shell');
  assert.equal(toolGroup(read), 'read');
  assert.equal(toolGroup(network), 'network');
  assert.equal(toolAllowedByMode(resolveAgentMode('minimal'), shell), true);
  assert.equal(toolAllowedByMode(resolveAgentMode('minimal'), read), false);
  assert.equal(toolAllowedByMode(resolveAgentMode('standard'), read), true);
});

test('完全访问允许工作区外路径，标准模式仍拒绝越界', () => {
  const sandboxRoot = resolve('tmp', 'workspace');
  const outside = resolve('tmp', 'outside.txt');
  const context = (approval: 'guarded' | 'unrestricted') =>
    ({ sandboxRoot, authorization: { approval } }) as unknown as Parameters<typeof resolveToolPath>[0];
  assert.equal(resolveToolPath(context('unrestricted'), '../outside.txt'), outside);
  assert.throws(() => resolveToolPath(context('guarded'), '../outside.txt'), /越界/);
});
