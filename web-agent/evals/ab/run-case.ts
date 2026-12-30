/**
 * evals/ab/run-case.ts —— A/B 单样本执行器：同一 RunOptions / 同一工具集 / 同一判分，只替换 AgentLoop 实例。
 */
import { mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { Kernel } from '../../kernel';
import { AgentRunner } from '../../core/chat/agent';
import { ApprovalBoard } from '../../core/chat/approvals';
import { createProvider } from '../../core/chat/provider';
import { createCodeModeTool } from '../../core/code-mode/tool';
import type { AgentMode } from '../../core/chat/mode-policy';
import type { AgentEvent, AgentLoop, RunOptions } from '../../kernel/loop';
import type { ProviderDef } from '../../kernel/types';
import { ReferenceLoop } from '../reference-loop';
import type { TaskPack } from '../tasks/types';
import type { EvalTarget } from '../loop/targets';
import type { AbArmSample, TokenBreakdown } from './metrics';
import { applyToolDescriptionAblation, buildScaffoldPrompt, type AbArmId, type ScaffoldAblationFlags } from './scaffolds';

export interface AbCaseConfig {
  root: string;
  target: EvalTarget;
  arm: AbArmId;
  task: TaskPack;
  maxCalls: number;
  caseTimeoutMs: number;
  agentMode: AgentMode;
  dir: string;
  /** 仅评测层实验开关，缺省零消融、与既有路径一致。 */
  ablationFlags?: ScaffoldAblationFlags;
  /** 采样 max_tokens 预算（思考模型需留足 reasoning 余量），所有对比臂必须同值；默认 4096。 */
  maxTokens?: number;
  /** 离线回放冒烟可注入自定义 provider（需 yield usage chunk 供统一计量）；默认走 createProvider(target)。 */
  providerFactory?: () => ProviderDef;
}

interface Meter {
  calls: number;
  tokens: TokenBreakdown;
  costUsd: number;
  error?: string;
}

/** 分段驱动状态：supplement / pauseAfterTurn 在 AgentLoop 契约层两臂同口径实现。 */
interface DriveState {
  turnsDone: number;
  supplemented: boolean;
  pauseRequested: boolean;
  lastCheckpointHistory: import('../../kernel/types').LLMMessage[];
}

function wrapMeter(
  base: ProviderDef,
  meter: Meter,
  callLimit: number,
  inputPrice?: number,
  outputPrice?: number,
  maxTokens = 4096,
): ProviderDef {
  const priceIn = inputPrice ?? base.models?.find((m) => m.modelId === base.defaultModel)?.priceIn ?? base.prices?.in;
  const priceOut = outputPrice ?? base.models?.find((m) => m.modelId === base.defaultModel)?.priceOut ?? base.prices?.out;
  return {
    ...base,
    async *chat(messages: Parameters<ProviderDef['chat']>[0], options: Parameters<ProviderDef['chat']>[1]) {
      const call = ++meter.calls;
      if (call > callLimit) throw new Error('EVAL_CALL_LIMIT');
      for await (const chunk of base.chat(messages, { ...options, temperature: 0, maxTokens })) {
        if (chunk.type === 'usage') {
          meter.tokens.input += chunk.input;
          meter.tokens.output += chunk.output;
          meter.tokens.cacheRead += chunk.cachedInput ?? 0;
          meter.tokens.cacheWrite += chunk.cacheWrite ?? 0;
          if (priceIn !== undefined && priceOut !== undefined)
            meter.costUsd += (chunk.input * priceIn + chunk.output * priceOut) / 1_000_000;
        }
        yield chunk;
      }
    },
  };
}

function createLoop(
  arm: AbArmId,
  kernel: Kernel,
): { run(opts: RunOptions): AsyncGenerator<AgentEvent>; approve(id: string, ok: boolean): boolean } {
  const board = new ApprovalBoard();
  if (arm === 'mainloop' || arm === 'mainloop-enhanced') {
    const runner = new AgentRunner(kernel, kernel.bus, board);
    return { run: (opts) => runner.run(opts), approve: (id, ok) => runner.approveApproval(id, ok) };
  }
  const ref: AgentLoop = new ReferenceLoop(kernel as never, board);
  return {
    run: (opts) => ref.run(opts),
    approve: (id, ok) => (ref as unknown as { approveApproval(id: string, ok: boolean): boolean }).approveApproval(id, ok),
  };
}

interface SegmentOutcome {
  answer: string;
  toolCalls: string[];
  approvals: number;
  completed: boolean;
  status: string;
  error?: string;
  segmentPaused: boolean;
}

function runOptions(
  cfg: AbCaseConfig,
  provider: ProviderDef,
  tools: ToolDef[],
  workspace: string,
  segCtrl: AbortController,
  outerSignal: AbortSignal,
  messages: RunOptions['messages'],
  callBudgetLeft: number,
  state: DriveState,
  onMeta: (msg: string) => void,
): { opts: RunOptions; isPausedByCheckpoint: () => boolean } {
  let checkpointPaused = false;
  const scaffold = buildScaffoldPrompt({ arm: cfg.arm, ablationFlags: cfg.ablationFlags });
  const effectiveTools = applyToolDescriptionAblation(tools, cfg.ablationFlags?.stripToolDescriptions === true);
  return {
    isPausedByCheckpoint: () => checkpointPaused,
    opts: {
      provider,
      model: cfg.target.model,
      messages,
      tools: effectiveTools,
      systemPrompt: scaffold.systemPrompt,
      ...(scaffold.contextMessages ? { contextMessages: scaffold.contextMessages } : {}),
      sandboxRoot: workspace,
      traceId: `ab-${cfg.arm}-${cfg.task.id}-${Date.now()}`,
      maxTurns: Math.max(4, callBudgetLeft + 2),
      contextWindow: 60000,
      signal: segCtrl.signal,
      onCheckpoint: (_turn, history, _evidence, step) => {
        if (step?.phase !== 'turn_end') return;
        state.turnsDone += 1;
        state.lastCheckpointHistory = history.slice();
        if (cfg.task.pauseAfterTurn && !state.pauseRequested && state.turnsDone >= cfg.task.pauseAfterTurn && !outerSignal.aborted) {
          state.pauseRequested = true;
          checkpointPaused = true;
          onMeta(`planned pause at turn_end=${state.turnsDone}`);
          segCtrl.abort();
        }
      },
      takeMessages: () => {
        if (state.supplemented || !cfg.task.supplement || state.turnsDone < cfg.task.supplement.afterTurn) return [];
        state.supplemented = true;
        onMeta(`supplement delivered via takeMessages at turn_end=${state.turnsDone}`);
        return [{ role: 'user', content: cfg.task.supplement.content }];
      },
    },
  };
}

async function consumeEvents(
  gen: AsyncGenerator<AgentEvent>,
  loop: { approve(id: string, ok: boolean): boolean },
  cfg: AbCaseConfig,
  trace: Record<string, unknown>[],
  isPausedByCheckpoint: () => boolean,
): Promise<Omit<SegmentOutcome, 'segmentPaused'>> {
  const toolCalls: string[] = [];
  let answer = '';
  let approvals = 0;
  let completed = false;
  let status = 'running';
  let error: string | undefined;
  try {
    for await (const ev of gen) {
      trace.push({ ts: Date.now(), ...ev } as Record<string, unknown>);
      if (ev.type === 'delta') answer += ev.text;
      if (ev.type === 'assistant_done') {
        completed = true;
        status = 'completed';
        answer = ev.content || answer;
      }
      if (ev.type === 'tool_start') toolCalls.push(ev.name);
      if (ev.type === 'approval_required') {
        approvals += 1;
        const approved = !(cfg.task.approvalPolicy === 'deny-first' && approvals === 1);
        loop.approve(ev.approvalId, approved);
      }
      if (ev.type === 'error') {
        status = ev.kind === 'aborted' ? 'aborted' : ev.error === 'EVAL_CALL_LIMIT' || ev.kind === 'max-turns' ? 'call_limit' : 'error';
        error = ev.error;
      }
    }
  } catch (err) {
    if (!isPausedByCheckpoint()) throw err;
    status = 'aborted';
  }
  return { answer, toolCalls, approvals, completed, status, ...(error !== undefined ? { error } : {}) };
}

async function runSegment(
  arm: AbArmId,
  kernel: Kernel,
  cfg: AbCaseConfig,
  provider: ProviderDef,
  tools: ToolDef[],
  workspace: string,
  outerSignal: AbortSignal,
  messages: RunOptions['messages'],
  callLimit: number,
  meter: Meter,
  state: DriveState,
  trace: Record<string, unknown>[],
): Promise<SegmentOutcome> {
  const segCtrl = new AbortController();
  const onOuterAbort = () => segCtrl.abort();
  outerSignal.addEventListener('abort', onOuterAbort, { once: true });
  if (outerSignal.aborted) segCtrl.abort();
  const onMeta = (msg: string) => trace.push({ ts: Date.now(), abMeta: msg } as Record<string, unknown>);
  const { opts, isPausedByCheckpoint } = runOptions(
    cfg,
    provider,
    tools,
    workspace,
    segCtrl,
    outerSignal,
    messages,
    Math.max(1, callLimit - meter.calls),
    state,
    onMeta,
  );
  try {
    const loop = createLoop(arm, kernel);
    const r = await consumeEvents(loop.run(opts), loop, cfg, trace, isPausedByCheckpoint);
    return { ...r, segmentPaused: isPausedByCheckpoint() && !outerSignal.aborted };
  } finally {
    outerSignal.removeEventListener('abort', onOuterAbort);
  }
}

/**
 * 两臂共享的分段调度器：
 * - supplement：优先在下一轮模型请求边界经 takeMessages 投递（两臂 RunOptions 契约一致）；
 *   若模型在到达指定轮次前提前完成未触发 takeMessages，则以 checkpoint 历史 + 补充消息续跑一次，确保两臂均收到。
 * - pauseAfterTurn：在第 N 次 turn_end（全部工具执行完毕）干净中止当前 loop 段，
 *   丢弃 loop 实例并以 checkpoint history 作为 messages 在新 loop 实例中恢复（模拟进程中断后恢复），只触发一次。
 */
async function driveAbTask(
  arm: AbArmId,
  kernel: Kernel,
  cfg: AbCaseConfig,
  provider: ProviderDef,
  tools: ToolDef[],
  workspace: string,
  outerSignal: AbortSignal,
  callLimit: number,
  meter: Meter,
  trace: Record<string, unknown>[],
): Promise<{
  answer: string;
  toolCalls: string[];
  approvals: number;
  completed: boolean;
  status: string;
  error?: string;
  resumes: number;
}> {
  const state: DriveState = {
    turnsDone: 0,
    supplemented: !cfg.task.supplement,
    pauseRequested: false,
    lastCheckpointHistory: [],
  };
  const allTools: string[] = [];
  let approvalsTotal = 0;
  let resumes = 0;
  let last: Omit<SegmentOutcome, 'segmentPaused'> = { answer: '', toolCalls: [], approvals: 0, completed: false, status: 'running' };
  let messages: RunOptions['messages'] = [{ role: 'user', content: cfg.task.prompt }];
  for (let seg = 0; seg < 4 && !outerSignal.aborted; seg++) {
    const r = await runSegment(arm, kernel, cfg, provider, tools, workspace, outerSignal, messages, callLimit, meter, state, trace);
    allTools.push(...r.toolCalls);
    approvalsTotal += r.approvals;
    last = r;
    if (r.segmentPaused) {
      resumes += 1;
      trace.push({ ts: Date.now(), abPauseResume: { afterTurns: state.turnsDone } } as Record<string, unknown>);
      const restored = state.lastCheckpointHistory.filter((m) => m.role !== 'system');
      messages = restored.length ? restored : [{ role: 'user', content: cfg.task.prompt }];
      continue;
    }
    if (!state.supplemented && cfg.task.supplement && r.completed && !outerSignal.aborted) {
      state.supplemented = true;
      trace.push({ ts: Date.now(), abMeta: 'supplement delivered via continuation after early completion' } as Record<string, unknown>);
      const prior = state.lastCheckpointHistory.filter((m) => m.role !== 'system');
      messages = [...prior, { role: 'user', content: cfg.task.supplement.content }];
      continue;
    }
    break;
  }
  if (outerSignal.aborted) {
    return {
      answer: last.answer,
      toolCalls: allTools,
      approvals: approvalsTotal,
      completed: false,
      status: 'aborted',
      error: 'CASE_TIMEOUT',
      resumes,
    };
  }
  return {
    answer: last.answer,
    toolCalls: allTools,
    approvals: approvalsTotal,
    completed: last.completed,
    status: last.status,
    ...(last.error ? { error: last.error } : {}),
    resumes,
  };
}

export async function runAbCase(cfg: AbCaseConfig): Promise<{ sample: AbArmSample; trace: Record<string, unknown>[] }> {
  const workspace = join(cfg.dir, 'workspace');
  mkdirSync(workspace, { recursive: true });
  await cfg.task.setup(workspace);
  const runtimeData = join(cfg.dir, 'runtime-data');
  const kernel = new Kernel(
    cfg.root,
    { sandboxRoot: workspace },
    { dataDir: runtimeData, userPluginsDir: join(cfg.dir, 'runtime-plugins'), corePluginsDir: join(cfg.root, 'core') },
  );
  const meter: Meter = { calls: 0, tokens: { input: 0, cacheRead: 0, cacheWrite: 0, output: 0 }, costUsd: 0 };
  const trace: Record<string, unknown>[] = [];
  const started = Date.now();
  const callLimit = Math.max(4, cfg.task.maxCalls ?? cfg.maxCalls);
  const timeoutMs = Math.max(5_000, cfg.task.timeoutMs ?? cfg.caseTimeoutMs);
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    for (const name of [...new Set(['tools-fs', 'powershell', ...(cfg.task.plugins ?? [])])]) {
      if (!kernel.plugins.get(name)) {
        await kernel.plugins.register(join(cfg.root, 'core', name));
        await kernel.plugins.enable(name);
      }
    }
    const tools =
      cfg.arm === 'mainloop-enhanced'
        ? [...kernel.plugins.tools().filter((t) => t.name !== 'codemode'), createCodeModeTool({ listTools: () => kernel.plugins.tools() })]
        : kernel.plugins.tools();
    const base = cfg.providerFactory
      ? cfg.providerFactory()
      : createProvider({
          id: cfg.target.provider,
          baseUrl: cfg.target.baseUrl,
          apiKey: cfg.target.apiKey,
          model: cfg.target.model,
          protocol: (cfg.target.protocol as 'openai' | 'anthropic' | undefined) ?? 'openai',
          inputPrice: cfg.target.inputPrice,
          outputPrice: cfg.target.outputPrice,
        });
    const provider = wrapMeter(base, meter, callLimit, cfg.target.inputPrice, cfg.target.outputPrice, cfg.maxTokens ?? 4096);
    const res = await driveAbTask(cfg.arm, kernel, cfg, provider, tools, workspace, ctrl.signal, callLimit, meter, trace);
    const checks = await safeChecks(cfg.task, workspace);
    for (const name of cfg.task.requiredTools ?? []) checks.push({ name: `调用过 ${name}`, passed: res.toolCalls.includes(name) });
    if (cfg.task.expectDiscovery) checks.push({ name: '调用了工具目录（manage_tools）', passed: res.toolCalls.includes('manage_tools') });
    if (cfg.task.expectApproval) checks.push({ name: '出现过审批请求', passed: res.approvals >= 1 });
    checks.push({ name: '任务正常完成终态', passed: res.completed });
    const passed = checks.every((c) => c.passed);
    return {
      sample: {
        arm: cfg.arm,
        task: cfg.task.id,
        model: cfg.target.model,
        provider: cfg.target.provider,
        passed,
        status: res.status,
        modelCalls: meter.calls,
        turns: meter.calls,
        tokens: meter.tokens,
        costUsd: Number(meter.costUsd.toFixed(6)),
        elapsedMs: Date.now() - started,
        checks,
        toolCalls: res.toolCalls,
        approvals: res.approvals,
        ...(res.resumes ? { resumes: res.resumes } : {}),
        answer: res.answer.slice(0, 4000),
        ...(res.error ? { error: res.error } : {}),
      },
      trace,
    };
  } catch (error) {
    trace.push({ ts: Date.now(), harnessError: error instanceof Error ? error.message : String(error) });
    return {
      sample: {
        arm: cfg.arm,
        task: cfg.task.id,
        model: cfg.target.model,
        provider: cfg.target.provider,
        passed: false,
        status: 'error',
        modelCalls: meter.calls,
        turns: meter.calls,
        tokens: meter.tokens,
        costUsd: Number(meter.costUsd.toFixed(6)),
        elapsedMs: Date.now() - started,
        checks: [{ name: '任务跑到终态', passed: false }],
        toolCalls: [],
        approvals: 0,
        answer: '',
        error: error instanceof Error ? error.message : String(error),
      },
      trace,
    };
  } finally {
    clearTimeout(timer);
    await kernel.stop().catch(() => undefined);
    try {
      rmSync(runtimeData, { recursive: true, force: true, maxRetries: 3 });
    } catch {
      /* Windows 句柄释放延迟不影响结果 */
    }
  }
}

async function safeChecks(task: TaskPack, workspace: string): Promise<{ name: string; passed: boolean }[]> {
  try {
    return await task.checks(workspace);
  } catch {
    return [{ name: 'checks 可执行', passed: false }];
  }
}
