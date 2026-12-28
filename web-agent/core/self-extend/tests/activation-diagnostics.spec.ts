import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { type ActivationHost, activationError } from '../activation';
import type { TaskPluginBinding } from '../../../kernel/core-sdk/tools';

describe('自扩展失败回滚证据链与结构化诊断', () => {
  test('失败事件携带阶段、错误码、诊断与回滚证据（保留旧版本与诊断文件）', () => {
    const events: Array<{ type: string; data: Record<string, unknown> }> = [];
    const host = {
      event: (type: string, data: Record<string, unknown>) => events.push({ type, data }),
    } as unknown as ActivationHost;
    const binding = { id: 'demo', hash: 'abc123' } as TaskPluginBinding;
    const error = activationError(host, binding, 'register', new Error('PLUGIN_DEPENDENCY_NOT_ACTIVE: base'), {
      loaderDisposed: true,
    }) as Error & { code: string; diagnostics: Array<{ stage: string; code: string }>; rollback: Record<string, unknown> };
    assert.equal(error.message, 'PLUGIN_DEPENDENCY_NOT_ACTIVE: base');
    assert.equal(error.code, 'PLUGIN_DEPENDENCY_NOT_ACTIVE');
    assert.equal(error.diagnostics[0].stage, 'register');
    assert.equal(error.rollback.stage, 'register');
    assert.equal(error.rollback.loaderDisposed, true);
    assert.equal(error.rollback.activePreserved, true);
    assert.equal(error.rollback.files, 'retained_for_diagnosis');
    assert.equal(error.rollback.previousVersionIntact, true);
    assert.equal(events.length, 1);
    assert.equal(events[0].type, 'plugin_activation_failed');
    assert.equal(events[0].data.id, 'demo');
    assert.equal(events[0].data.hash, 'abc123');
    assert.equal((events[0].data.rollback as Record<string, unknown>).previousVersionIntact, true);
  });

  test('已有 loader 诊断优先保留，并透传错误码', () => {
    const events: Array<{ type: string; data: Record<string, unknown> }> = [];
    const host = { event: (type: string, data: Record<string, unknown>) => events.push({ type, data }) } as unknown as ActivationHost;
    const binding = { id: 'demo2', hash: 'h2' } as TaskPluginBinding;
    const original = Object.assign(new Error('PLUGIN_START_FAILED: boom'), {
      diagnostics: [{ stage: 'loader', code: 'SYNTAX', message: 'bad token' }],
    });
    const error = activationError(host, binding, 'start', original, { loaderDisposed: true }) as Error & {
      diagnostics: Array<{ stage: string }>;
    };
    assert.equal(error.diagnostics.length, 1);
    assert.equal(error.diagnostics[0].stage, 'loader');
  });
});
