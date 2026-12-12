/**
 * ui/src/workspace-label.ts —— 用户可见的工作区名称
 *
 * 团队会话的物理路径是 `<project>/.tenants/<tenant>`，直接显示 basename 会得到
 * `.tenants` 或租户目录名；名称缺失时应回退到项目目录名，而不是暴露租户路径。
 */
import type { WorkspaceInfo } from './workspace-types';

export function workspaceLabel(project: Pick<WorkspaceInfo, 'name' | 'path'>): string {
  const name = project.name?.trim();
  if (name) return name;
  const parts = project.path.split(/[\\/]/).filter(Boolean);
  const tenants = parts.lastIndexOf('.tenants');
  if (tenants > 0) return parts[tenants - 1] ?? project.path;
  return parts.at(-1) || project.path;
}
