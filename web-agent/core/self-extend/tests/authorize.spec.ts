import assert from 'node:assert/strict';
import test from 'node:test';
import type { PluginManifest } from '../../../kernel/plugin-api';
import { assertPluginGrant, type GrantScope } from '../authorize';

const manifest = (overrides: Partial<PluginManifest> = {}): PluginManifest => ({
  apiVersion: 2,
  id: 'auth-demo',
  name: 'auth-demo',
  version: '1.0.0',
  entry: 'index.ts',
  permissions: { capabilities: { tool: ['count_words'] } },
  ...overrides,
});

const scope = (overrides: Partial<GrantScope> = {}): GrantScope => ({
  grant: { enabled: true, permissions: ['workspace.read'], dependencies: ['math'] },
  readOnly: false,
  ...overrides,
});

const denied = (fn: () => void, pattern: RegExp): void => {
  assert.throws(fn, (error: Error) => pattern.test(error.message));
};

test('授权校验放行合法插件', () => {
  assert.doesNotThrow(() => assertPluginGrant(scope(), manifest()));
  assert.doesNotThrow(() => assertPluginGrant(scope()));
});

test('未授权与只读会话一律拒绝', () => {
  denied(() => assertPluginGrant(scope({ grant: undefined }), manifest()), /PLUGIN_DEVELOPMENT_NOT_AUTHORIZED/);
  denied(
    () => assertPluginGrant(scope({ grant: { enabled: false, permissions: [], dependencies: [] } }), manifest()),
    /PLUGIN_DEVELOPMENT_NOT_AUTHORIZED/,
  );
  denied(() => assertPluginGrant(scope({ readOnly: true }), manifest()), /PLUGIN_DEVELOPMENT_NOT_AUTHORIZED/);
});

test('越权能力与未授权依赖在激活前就拒绝', () => {
  const unsupported = manifest({ permissions: { capabilities: { quantum: ['x'] } as never } });
  denied(() => assertPluginGrant(scope(), unsupported), /PLUGIN_CAPABILITY_UNSUPPORTED/);
  const dep = manifest({ permissions: { capabilities: { tool: [] }, dependencies: ['heavy'] } });
  denied(() => assertPluginGrant(scope(), dep), /PLUGIN_DEPENDENCY_NOT_AUTHORIZED/);
  assert.doesNotThrow(() => assertPluginGrant(scope(), manifest({ permissions: { capabilities: {}, dependencies: ['math'] } })));
});

test('essential 与直连运行时同样被拒', () => {
  denied(() => assertPluginGrant(scope(), manifest({ essential: true })), /PLUGIN_ESSENTIAL_NOT_ALLOWED/);
  const process = manifest({ permissions: { capabilities: {}, runtime: { process: true } } });
  denied(() => assertPluginGrant(scope(), process), /PLUGIN_DIRECT_RUNTIME_NOT_ALLOWED/);
  const fs = manifest({ permissions: { capabilities: {}, runtime: { filesystem: 'full' } } });
  denied(() => assertPluginGrant(scope(), fs), /PLUGIN_DIRECT_RUNTIME_NOT_ALLOWED/);
  assert.doesNotThrow(() =>
    assertPluginGrant(scope(), manifest({ permissions: { capabilities: {}, runtime: { filesystem: 'storage' } } })),
  );
});
