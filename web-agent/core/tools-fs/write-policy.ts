import { relative } from 'node:path';
import { classifyPath, resolveToolPath } from './sdk';
import type { ToolContext } from '../../kernel/plugin-api';

export type WritePolicyContext = {
  config: { get<T>(key: string, fallback: T): T };
  paths: { root: string };
};

/** 写/改类工具的审批判定：敏感目标（.env、data、config.json、项目规则）一律要用户批准，
 *  不受 `tools.writeRequiresApproval` 开关影响——那个开关管的是普通工作区文件。 */
export function createWritePolicy(ctx: WritePolicyContext) {
  const writeNeedsApproval = () => ctx.config.get<boolean>('tools.writeRequiresApproval', false);
  const pluginReviewOptions = () => ({
    allowedDependencies: ctx.config.get<string[]>('plugins.allowedDependencies', []),
  });
  const bases = (sandboxRoot: string) => ({ sandboxRoot, projectRoot: ctx.paths.root });

  const writeGate = (args: unknown, tctx: ToolContext): { needsApproval: boolean; reason: string } => {
    if (tctx.authorization?.approval === 'unrestricted') return { needsApproval: false, reason: '' };
    let file: string;
    try {
      file = resolveToolPath(tctx, String((args as { path?: string })?.path ?? ''));
    } catch {
      return { needsApproval: true, reason: '路径无法解析（越界或非法），按高危处理' };
    }
    const policy = classifyPath(file, bases(tctx.sandboxRoot));
    if (policy.write === 'approval') {
      return { needsApproval: true, reason: `写入敏感位置：${policy.reason}` };
    }
    return { needsApproval: writeNeedsApproval(), reason: '写入工作区文件' };
  };

  /** handler 侧纵深防御（与 powershell/delete_file 同一口径）：执行器审批门是主防线，
   *  这里兜住「绕过门直接调 handler」的情形；policyApproved 是用户策略规则的合法授权。 */
  const sensitiveBypass = (file: string, tctx: ToolContext): { ok: false; needsApproval: boolean; approvalSummary: string } | null => {
    if (tctx.authorization?.approval === 'unrestricted') return null;
    const policy = classifyPath(file, bases(tctx.sandboxRoot));
    if (policy.write !== 'approval') return null;
    if (tctx.approved || tctx.policyApproved) return null;
    return {
      ok: false,
      needsApproval: true,
      approvalSummary: `写入敏感位置需用户批准（${policy.reason}）\n路径：${relative(tctx.sandboxRoot, file)}`,
    };
  };

  return { writeGate, sensitiveBypass, pluginReviewOptions };
}

export function artifactScopeError(
  args: unknown,
  tctx: ToolContext,
  artifactPath: (path: string) => string | null | undefined,
): string | null {
  if (tctx.authorization?.approval === 'unrestricted') return null;
  const paths = tctx.authorization?.artifactWritePaths;
  if (!paths) return null;
  const path = (args as { path?: string })?.path ?? '';
  if (tctx.authorization?.readOnly || !paths.includes(artifactPath(path) ?? '')) return '分工只能写入契约声明的产物路径';
  return null;
}
