import { randomUUID } from 'node:crypto';
import { rmSync } from 'node:fs';
import { join } from 'node:path';
import type { PluginContext, ToolContext, ToolDef, ToolResult } from '../../../kernel/plugin-api';
import { externalApplyEvidence, externalRunEvidence, type ExternalRunMeta } from './evidence';
import { applyPendingChange, pendingChangesRoot, registerPendingChange } from './pending';
import { findExternalAgent } from './registry';
import type { ExternalAgentAdapter, ExternalAgentMode, ExternalAgentResult } from './types';
import { createIsolatedWorkspace } from './worktree';
import { recordSubagentCost } from '../cost-ledger';

interface ExternalToolArgs {
  objective?: string;
  agentId?: string;
  mode?: ExternalAgentMode;
}

interface ApplyArgs {
  changeId?: string;
  digest?: string;
}

function parseMode(value: unknown): ExternalAgentMode {
  return value === 'review' ? 'review' : value === 'write' ? 'write' : 'read';
}

function resolveRequest(adapters: ExternalAgentAdapter[], args: ExternalToolArgs) {
  const objective = String(args.objective ?? '').trim();
  if (!objective) return { error: '缺少 objective' };
  if (objective.length > 2000) return { error: 'objective 过长（≤2000 字符）' };
  const agentId = args.agentId?.trim() || adapters[0]?.id;
  const adapter = agentId ? findExternalAgent(adapters, agentId) : undefined;
  if (!adapter) return { error: `外部代理未启用或不存在：${agentId ?? '未配置'}` };
  const mode = parseMode(args.mode);
  if (mode === 'write' && !adapter.allowWrite) {
    return { error: `外部代理 ${adapter.id} 未显式开启写模式（allowWrite=true）` };
  }
  return { objective, adapter, mode };
}

function resultToToolResult(result: ExternalAgentResult, meta: ExternalRunMeta): ToolResult {
  const evidence = [externalRunEvidence(meta, result)];
  return result.ok
    ? { ok: true, data: result, evidence }
    : { ok: false, error: result.error ?? '外部代理执行失败', data: result, evidence };
}

function recordExternalRun(tctx: ToolContext, adapter: ExternalAgentAdapter, objective: string, result: ExternalAgentResult): void {
  recordSubagentCost({
    kind: 'external',
    ...(tctx.runId ? { parentRunId: tctx.runId } : {}),
    ...(tctx.sessionId ? { sessionId: tctx.sessionId } : {}),
    objective,
    engineId: adapter.id,
    startedAt: Date.now() - result.durationMs,
    durationMs: result.durationMs,
    tokensIn: result.usage?.inputTokens ?? 0,
    tokensOut: result.usage?.outputTokens ?? 0,
    costUsd: result.usage?.costUsd ?? 0,
    costStatus: result.costStatus,
    status: result.ok ? 'ok' : result.cancelled ? 'cancelled' : 'error',
    ...(result.ok ? {} : { error: (result.error ?? result.failure ?? '执行失败').slice(0, 200) }),
  });
}

async function runRegular(
  adapter: ExternalAgentAdapter,
  objective: string,
  mode: ExternalAgentMode,
  tctx: ToolContext,
): Promise<ToolResult> {
  const result = await adapter.run({
    objective,
    mode,
    workspace: tctx.sandboxRoot,
    signal: tctx.signal ?? tctx.runSignal,
  });
  recordExternalRun(tctx, adapter, objective, result);
  return resultToToolResult(result, { agentId: adapter.id, mode });
}

async function runWrite(adapter: ExternalAgentAdapter, objective: string, tctx: ToolContext): Promise<ToolResult> {
  const meta: ExternalRunMeta = { agentId: adapter.id, mode: 'write' };
  let isolated: Awaited<ReturnType<typeof createIsolatedWorkspace>>;
  try {
    isolated = await createIsolatedWorkspace(tctx.sandboxRoot);
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  }
  const snapshotDir = join(pendingChangesRoot(), randomUUID());
  try {
    const result = await adapter.run({
      objective,
      mode: 'write',
      workspace: isolated.execWorkspace,
      signal: tctx.signal ?? tctx.runSignal,
    });
    if (!result.ok) {
      recordExternalRun(tctx, adapter, objective, result);
      return resultToToolResult(result, meta);
    }
    const capture = await isolated.capture(snapshotDir);
    const change = registerPendingChange({
      capture,
      snapshotDir,
      baseRoot: isolated.gitRoot,
      tenantId: tctx.tenantId ?? 'default',
      ...(tctx.runId ? { runId: tctx.runId } : {}),
    });
    recordExternalRun(tctx, adapter, objective, result);
    return resultToToolResult({ ...result, change }, meta);
  } catch (error) {
    rmSync(snapshotDir, { recursive: true, force: true });
    return { ok: false, error: `外部代理写任务失败：${error instanceof Error ? error.message : String(error)}` };
  } finally {
    await isolated.cleanup();
  }
}

type ExternalAgentSource = ExternalAgentAdapter[] | (() => ExternalAgentAdapter[]);

function sourceAdapters(source: ExternalAgentSource): ExternalAgentAdapter[] {
  return typeof source === 'function' ? source() : source;
}

function externalToolHandler(source: ExternalAgentSource) {
  return async (args: ExternalToolArgs, tctx: ToolContext): Promise<ToolResult> => {
    const request = resolveRequest(sourceAdapters(source), args);
    if ('error' in request) return { ok: false, error: request.error };
    if (request.mode === 'write') return runWrite(request.adapter, request.objective, tctx);
    return runRegular(request.adapter, request.objective, request.mode, tctx);
  };
}

function assessExternalApproval(args: unknown): { needsApproval: boolean; reason: string } {
  const mode = parseMode((args as ExternalToolArgs | undefined)?.mode);
  return mode === 'write'
    ? { needsApproval: true, reason: '外部代理以写模式在隔离 Git 副本中运行，需要用户确认' }
    : { needsApproval: false, reason: '' };
}

export function externalAgentToolDef(source: ExternalAgentSource): ToolDef {
  return {
    version: '1.0.0',
    permissions: ['process'],
    group: 'delegate',
    delegates: true,
    name: 'run_external_agent',
    usage: 'run_external_agent {"objective":"审查这次改动","agentId":"可选","mode":"read"}',
    risk: 'medium',
    costHint: 'high',
    sideEffect: 'external',
    assessApproval: assessExternalApproval,
    limits:
      '仅调用用户显式启用并配置的外部代理子进程；默认只读/审查模式，结果只交给当前父级；不读取外部代理密钥。' +
      '写模式（需配置 allowWrite=true）只在隔离 Git worktree 中执行，返回 diff/文件列表与待确认 changeId，不会直接改当前工作区。',
    output: '{ok, answer, externalSessionId?, usage?, costStatus, durationMs, change?}',
    timeoutMs: 130_000,
    description:
      '委派给用户显式启用的外部 Agent 子进程（只读/审查模式），与内部子代理隔离。' +
      '未配置外部代理时该工具不会出现在工具目录中；成本无法从外部代理返回时标为 unknown，不伪造为 0。' +
      '写模式在隔离 worktree 中运行并返回待确认 diff，必须经 apply_external_changes 审批后才会应用。',
    parameters: {
      type: 'object',
      properties: {
        objective: { type: 'string', description: '要外部代理独立完成的目标（≤2000 字符）' },
        agentId: { type: 'string', description: '可选；配置的外部代理 id，缺省使用第一个已启用代理' },
        mode: { type: 'string', enum: ['read', 'review', 'write'], description: '调用模式，默认 read；write 需要审批与 allowWrite' },
      },
      required: ['objective'],
      additionalProperties: false,
    },
    outputSchema: { type: 'object' },
    handler: externalToolHandler(source),
  };
}

async function applyHandler(args: ApplyArgs, tctx: ToolContext): Promise<ToolResult> {
  const changeId = String(args.changeId ?? '').trim();
  const digest = String(args.digest ?? '').trim();
  if (!changeId || !digest) return { ok: false, error: '缺少 changeId 或 digest' };
  try {
    const result = applyPendingChange({
      changeId,
      digest,
      tenantId: tctx.tenantId ?? 'default',
      ...(tctx.runId ? { runId: tctx.runId } : {}),
    });
    return {
      ok: true,
      data: {
        changeId: result.changeId,
        digest: result.digest,
        applied: result.applied,
        fileCount: result.files.length,
        files: result.files.slice(0, 20),
      },
      evidence: [externalApplyEvidence(result)],
    };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  }
}

export function applyExternalChangesToolDef(): ToolDef {
  return {
    version: '1.0.0',
    permissions: ['workspace.write'],
    group: 'write',
    name: 'apply_external_changes',
    usage: 'apply_external_changes {"changeId":"...","digest":"..."}',
    risk: 'high',
    approval: true,
    costHint: 'low',
    sideEffect: 'write',
    limits:
      '只应用本任务外部代理写模式返回的待确认变更；校验 diff 指纹、租户/任务归属与原工作区基线，' +
      '原工作区有并发改动、变更过期（30 分钟）或文件数超限时拒绝写入。',
    output: '{ok, changeId, digest, applied, fileCount, files, evidence}',
    timeoutMs: 30_000,
    description:
      '在用户确认后，把外部代理在隔离 Git worktree 中产生的变更应用到当前工作区；' +
      '需要用户审批（high risk），指纹不匹配、归属不符或原工作区已变化时拒绝写入。',
    parameters: {
      type: 'object',
      properties: {
        changeId: { type: 'string', description: 'run_external_agent 写模式返回的 changeId' },
        digest: { type: 'string', description: '对应变更的 diff 指纹（digest）' },
      },
      required: ['changeId', 'digest'],
      additionalProperties: false,
    },
    outputSchema: { type: 'object' },
    handler: applyHandler,
  };
}

/** 按当前启用的引擎注册工具，返回撤销函数；配置热更新时由插件先撤销再重建。 */
export function registerExternalAgentTool(ctx: PluginContext, source: ExternalAgentSource): () => void {
  const adapters = sourceAdapters(source);
  if (!adapters.length) return () => {};
  const disposers: (() => void)[] = [ctx.register({ kind: 'tool', tool: externalAgentToolDef(source) })];
  if (adapters.some((adapter) => adapter.allowWrite)) {
    disposers.push(ctx.register({ kind: 'tool', tool: applyExternalChangesToolDef() }));
  }
  return () => {
    for (const dispose of disposers.splice(0)) dispose();
  };
}
