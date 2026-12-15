/** tools-fs 对内统一的内核依赖面：新增文件只经此模块取 SDK，避免边界计数随拆分膨胀。 */
import { resolve } from 'node:path';
import type { ToolContext } from '../../kernel/plugin-api';
import { isDeniedReadPath, resolveInSandbox } from '../../kernel/core-sdk/content';

/** 工具路径解析的唯一入口：完全访问时不强制工作区边界，其余模式保持硬边界。 */
export function resolveToolPath(context: Pick<ToolContext, 'sandboxRoot' | 'authorization'>, path: string): string {
  return context.authorization?.approval === 'unrestricted'
    ? resolve(context.sandboxRoot, path || '.')
    : resolveInSandbox(context.sandboxRoot, path);
}

/** 完全访问下敏感路径保护/审批一并关闭；身份与租户门仍由执行器先行判定。 */
export function isUnrestricted(context: Pick<ToolContext, 'authorization'>): boolean {
  return context.authorization?.approval === 'unrestricted';
}

export function isReadDeniedFor(
  context: Pick<ToolContext, 'authorization'>,
  absPath: string,
  sandboxRoot: string,
  projectRoot?: string,
): boolean {
  return context.authorization?.approval !== 'unrestricted' && isDeniedReadPath(absPath, sandboxRoot, projectRoot);
}

export {
  contractArtifactPath,
  resolveInSandbox,
  isProtectedWritePath,
  isDeniedReadPath,
  classifyPath,
  readTextSmart,
  matchesGlob,
  type ReadResult,
} from '../../kernel/core-sdk/content';
export { reviewPluginWrite } from '../../kernel/core-sdk/plugins';
