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
      // 越界/非法路径在 handler 里必然被同一套解析拒绝；不要用一个注定失败的
      // 操作去打扰用户点「批准」（旧行为会让沙箱逃逸尝试看起来像可授权的写）。
      return { needsApproval: false, reason: '路径无法解析（越界或非法），交给 handler 拒绝' };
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
