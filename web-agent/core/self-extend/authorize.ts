import type { PluginManifest } from '../../kernel/plugin-api';
import { kinds } from './shared';

/** 只取校验需要的字段，避免把 core-sdk 的授权类型再引一遍 */
export interface DevelopmentGrant {
  readonly enabled: boolean;
  readonly permissions: readonly string[];
  readonly dependencies: readonly string[];
}

export interface GrantScope {
  readonly grant?: DevelopmentGrant;
  readonly readOnly: boolean;
}

/** 开发授权的前置校验：未授权、只读、越权能力或直连运行时都在这里拒绝。 */
export const assertPluginGrant = ({ grant, readOnly }: GrantScope, manifest?: PluginManifest): void => {
  if (!grant?.enabled || readOnly) throw new Error('PLUGIN_DEVELOPMENT_NOT_AUTHORIZED');
  if (manifest?.essential) throw new Error('PLUGIN_ESSENTIAL_NOT_ALLOWED');
  if (manifest && Object.keys(manifest.permissions.capabilities).some((kind) => !kinds.includes(kind)))
    throw new Error('PLUGIN_CAPABILITY_UNSUPPORTED');
  if (manifest?.permissions.dependencies?.some((name) => !grant.dependencies.includes(name)))
    throw new Error('PLUGIN_DEPENDENCY_NOT_AUTHORIZED');
  const runtime = manifest?.permissions.runtime;
  if (
    runtime?.process ||
    (runtime?.filesystem && runtime.filesystem !== 'none' && runtime.filesystem !== 'storage') ||
    (runtime?.network && runtime.network !== 'none')
  )
    throw new Error('PLUGIN_DIRECT_RUNTIME_NOT_ALLOWED: 使用 ToolContext.invoke 调用宿主工具');
};
