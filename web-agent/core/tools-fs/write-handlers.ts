import { existsSync, mkdirSync, rmSync, statSync } from 'node:fs';
import { relative, resolve } from 'node:path';
import { contractArtifactPath, isProtectedWritePath, readTextSmart, resolveToolPath, reviewPluginWrite } from './sdk';
import type { ToolContext, ToolResult } from '../../kernel/plugin-api';
import type { EditOp } from './fssearch';
import { applyEdits, convertEol, detectEol } from './fssearch';
import type { createWritePolicy } from './write-policy';
import { artifactScopeError } from './write-policy';
import { MAX_EDIT_BYTES, atomicWrite, fileSize, fileVersion, invalidateFileCaches, startsWithBom, versionConflict } from './shared';

type Policy = ReturnType<typeof createWritePolicy>;

function isProtectedWrite(file: string, tctx: ToolContext, projectRoot: string): boolean {
  return (
    tctx.authorization?.approval !== 'unrestricted' &&
    !tctx.authorization?.frameworkChangeId &&
    isProtectedWritePath(file, tctx.sandboxRoot, projectRoot, !tctx.runId)
  );
}

function deleteNeedsApproval(tctx: ToolContext): boolean {
  return tctx.authorization?.approval !== 'unrestricted' && !tctx.approved && !tctx.policyApproved;
}

type PreparedWrite = { ok: true; file: string } | { ok: false; result: ToolResult };

function resolveWriteFile(path: string | undefined, tctx: ToolContext): PreparedWrite {
  try {
    return { ok: true, file: resolveToolPath(tctx, path ?? '') };
  } catch (error) {
    return {
      ok: false,
      result: {
        ok: false,
        error: error instanceof Error ? error.message : String(error),
        failure: { code: 'PATH_OUTSIDE_SANDBOX', retryable: false, outcome: 'not_started' },
      },
    };
  }
}

/** 写盘前的全部拒绝条件集中在这里；handler 只负责真正的写与证据。 */
function prepareWrite(
  args: { path?: string; content?: string; expectedVersion?: string | null },
  tctx: ToolContext,
  projectRoot: string,
  policy: Policy,
): PreparedWrite {
  const scopeError = artifactScopeError(args, tctx, (path) => contractArtifactPath(tctx.sandboxRoot, path));
  if (scopeError) return { ok: false, result: { ok: false, error: scopeError } };
  const resolved = resolveWriteFile(args.path, tctx);
  if (!resolved.ok) return resolved;
  const file = resolved.file;
  if (isProtectedWrite(file, tctx, projectRoot)) {
    return {
      ok: false,
      result: {
        ok: false,
        error: `拒绝写入内核保护区（kernel/、core/chat/）: ${relative(tctx.sandboxRoot, file)}。如确需修改 agent 运行时核心，请在开发者权限下创建隔离框架副本。`,
      },
    };
  }
  if (args.content === undefined) return { ok: false, result: { ok: false, error: '缺少 content' } };
  const conflict = versionConflict(file, args.expectedVersion);
  if (conflict) return { ok: false, result: conflict };
  const gate = policy.sensitiveBypass(file, tctx);
  if (gate) return { ok: false, result: gate };
  const review =
    tctx.authorization?.approval === 'unrestricted'
      ? undefined
      : reviewPluginWrite(tctx.sandboxRoot, file, args.content, policy.pluginReviewOptions());
  if (review && !review.ok) {
    return {
      ok: false,
      result: {
        ok: false,
        error: `插件源码未通过静态安全审查：${review.issues.map((issue) => issue.message).join('；')}`,
        data: { path: relative(tctx.sandboxRoot, file), issues: review.issues },
      },
    };
  }
  return { ok: true, file };
}

export async function writeFileHandler(
  args: { path?: string; content?: string; expectedVersion?: string | null },
  tctx: ToolContext,
  projectRoot: string,
  policy: Policy,
): Promise<ToolResult> {
  const prepared = prepareWrite(args, tctx, projectRoot, policy);
  if (!prepared.ok) return prepared.result;
  const file = prepared.file;
  const content = args.content ?? '';
  const nextBytes = Buffer.byteLength(content, 'utf8');
  try {
    tctx.quota?.assertWritable(Math.max(0, nextBytes - fileSize(file)));
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  }
  try {
    mkdirSync(resolve(file, '..'), { recursive: true });
    atomicWrite(file, content);
  } catch (error) {
    return {
      ok: false,
      error: `写入失败（${relative(tctx.sandboxRoot, file)}）：${error instanceof Error ? error.message : String(error)}`,
      failure: { code: 'WRITE_TARGET_INVALID', retryable: false, outcome: 'not_started' },
    };
  }
  tctx.quota?.invalidate?.();
  invalidateFileCaches(tctx);
  const relPath = relative(tctx.sandboxRoot, file);
  const version = fileVersion(file);
  return {
    ok: true,
    data: { path: relPath, bytes: nextBytes, version },
    evidence: [
      {
        kind: 'file',
        artifact: true,
        label: `已写入 ${relPath}`,
        ref: relPath,
        ...(version ? { value: { version } } : {}),
      },
    ],
  };
}

function editGuard(file: string, args: { edits?: EditOp[] }, tctx: ToolContext, projectRoot: string) {
  if (isProtectedWrite(file, tctx, projectRoot)) {
    return { ok: false as const, error: `拒绝编辑内核保护区（kernel/、core/chat/）: ${relative(tctx.sandboxRoot, file)}` };
  }
  if (!existsSync(file)) return { ok: false as const, error: `文件不存在: ${relative(tctx.sandboxRoot, file)}——新建请用 write_file` };
  const st = statSync(file);
  if (!st.isFile()) return { ok: false as const, error: '目标不是文件' };
  if (st.size > MAX_EDIT_BYTES) return { ok: false as const, error: `文件过大（${st.size} 字节 > ${MAX_EDIT_BYTES}），edit_file 不支持` };
  if (!Array.isArray(args.edits) || !args.edits.length) return { ok: false as const, error: 'edits 不能为空' };
  if (args.edits.length > 50) return { ok: false as const, error: '单次最多 50 处编辑' };
  return { ok: true as const, st };
}

function editFailed(reason: string): ToolResult {
  return {
    ok: false,
    error: `${reason}（文件未改动）`,
    failure: { code: 'EDIT_NO_MATCH', retryable: false, outcome: 'not_started' },
  };
}

function pluginReviewFailure(file: string, tctx: ToolContext, text: string, policy: Policy): ToolResult | undefined {
  if (tctx.authorization?.approval === 'unrestricted') return;
  const review = reviewPluginWrite(tctx.sandboxRoot, file, text, policy.pluginReviewOptions());
  if (!review || review.ok) return;
  return {
    ok: false,
    error: `插件源码未通过静态安全审查：${review.issues.map((issue) => issue.message).join('；')}（文件未改动）`,
    data: { path: relative(tctx.sandboxRoot, file), issues: review.issues },
  };
}

export async function editFileHandler(
  args: { path?: string; edits?: EditOp[]; expectedVersion?: string },
  tctx: ToolContext,
  projectRoot: string,
  policy: Policy,
): Promise<ToolResult> {
  const scopeError = artifactScopeError(args, tctx, (path) => contractArtifactPath(tctx.sandboxRoot, path));
  if (scopeError) return { ok: false, error: scopeError };
  const resolved = resolveWriteFile(args.path, tctx);
  if (!resolved.ok) return resolved.result;
  const file = resolved.file;
  const guard = editGuard(file, args, tctx, projectRoot);
  if (!guard.ok) return guard;
  const conflict = versionConflict(file, args.expectedVersion);
  if (conflict) return conflict;
  const gate = policy.sensitiveBypass(file, tctx);
  if (gate) return gate;
  const bom = startsWithBom(file);
  const r = readTextSmart(file);
  if (r.isBinary) return { ok: false, error: '二进制文件不可编辑' };
  const eol = detectEol(r.text);
  const edits = (args.edits ?? []).map((e) => ({
    oldText: convertEol(String(e.oldText ?? ''), eol),
    newText: convertEol(String(e.newText ?? ''), eol),
    replaceAll: !!e.replaceAll,
  }));
  const outcome = applyEdits(r.text, edits);
  if (!outcome.ok) return editFailed(outcome.error);
  const reviewFailure = pluginReviewFailure(file, tctx, outcome.text, policy);
  if (reviewFailure) return reviewFailure;
  const bytesAfter = Buffer.byteLength((bom ? '\ufeff' : '') + outcome.text, 'utf8');
  try {
    tctx.quota?.assertWritable(Math.max(0, bytesAfter - guard.st.size));
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  }
  atomicWrite(file, (bom ? '\ufeff' : '') + outcome.text);
  tctx.quota?.invalidate?.();
  invalidateFileCaches(tctx);
  const version = fileVersion(file);
  return {
    ok: true,
    data: {
      path: relative(tctx.sandboxRoot, file),
      edits: outcome.applied,
      version,
      bytesBefore: guard.st.size,
      bytesAfter,
    },
    evidence: [
      {
        kind: 'file',
        artifact: true,
        label: `已编辑 ${relative(tctx.sandboxRoot, file)}`,
        ref: relative(tctx.sandboxRoot, file),
        ...(version ? { value: { version } } : {}),
      },
    ],
  };
}

export async function deleteFileHandler(args: { path?: string }, tctx: ToolContext, projectRoot: string): Promise<ToolResult> {
  let target: string;
  try {
    target = resolveToolPath(tctx, args.path ?? '');
  } catch (error) {
    return {
      ok: false,
      error: error instanceof Error ? error.message : String(error),
      failure: { code: 'PATH_OUTSIDE_SANDBOX', retryable: false, outcome: 'not_started' },
    };
  }
  if (!existsSync(target)) return { ok: false, error: `目标不存在: ${relative(tctx.sandboxRoot, target) || '.'}` };
  const rel = relative(tctx.sandboxRoot, target) || '.';
  if (rel === '.') return { ok: false, error: '不能删除沙箱根目录' };
  if (isProtectedWrite(target, tctx, projectRoot)) {
    return {
      ok: false,
      error: `拒绝删除内核保护区（kernel/、core/chat/）: ${rel}。如确需修改 agent 运行时核心，请在开发者权限下创建隔离框架副本。`,
    };
  }
  // A8：删除的 handler 侧二次校验保留，但必须承认用户策略规则的放行
  //（policyApproved 此前未透传，规则 allow 会被这里误拦）
  if (deleteNeedsApproval(tctx)) {
    return { ok: false, needsApproval: true, approvalSummary: `删除文件/目录\n路径：${rel}` };
  }
  const st = statSync(target);
  try {
    rmSync(target, { force: true });
  } catch (err) {
    return { ok: false, error: `删除失败（非空目录不允许递归删除）: ${err instanceof Error ? err.message : String(err)}` };
  }
  invalidateFileCaches(tctx);
  return {
    ok: true,
    data: { removed: rel, type: st.isDirectory() ? 'dir' : 'file' },
    evidence: [{ kind: 'file', label: `已删除 ${rel}`, ref: rel }],
  };
}
