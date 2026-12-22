/**
 * eval:loop 的执行装置：起 Kernel + RunService + AgentRunner，驱动一次真实工具循环。
 * 题目住在 evals/tasks/，这里只负责「怎么跑」与「采哪些数」。
 */
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { Kernel } from '../../kernel';
import { AgentRunner } from '../../core/chat/agent';
import { freehandSystemPrompt } from '../../core/chat/profile';
import { modeOfRecord, resolveAgentMode, toolAllowedByMode, type AgentMode } from '../../core/chat/mode-policy';
import { globalApprovalBoard } from '../../core/chat/approvals';
import { createProvider } from '../../core/chat/provider';
import { Store } from '../../server/db';
import { RunService } from '../../server/run-service';
import type { RunOptions } from '../../kernel/loop';
import type { ToolDef } from '../../kernel/types';
import type { Check, TaskPack } from '../tasks/types';
import type { EvalTarget } from './targets';

export type Sample = {
  /** 稳定目标 id（Provider + 模型的逻辑组合）。 */
  target: string;
  provider: string;
  model: string;
  task: string;
  passed: boolean;
  status: string;
  calls: number;
  turns: number;
  elapsedMs: number;
  paused: boolean;
  supplemented: boolean;
  checks: Check[];
  answer: string;
  toolCalls: string[];
  approvals: number;
  costUsd: number;
  tokensIn: number;
  tokensOut: number;
  /** 首轮模型调用的 input+output token；用来观察模式提示词的首屏成本。 */
  firstTurnTokens?: number;
  forcedFinal: boolean;
  /** 哪几次调用里模型看到了环境状态（用于判断状态是否真的送到模型眼前）。 */
  notices?: number[];
  error?: string;
  runError?: string;
};

export type LoopConfig = {
  root: string;
  targets: EvalTarget[];
  requestTimeoutMs: number;
  maxCalls: number;
  caseTimeoutMs: number;
  /** Agent 预设；默认 standard，保持既有评测口径。 */
  agentMode?: AgentMode;
  /** 每轮 history 副本里追加运行时 meter；缺省跟随 profile。 */
  agentMeter?: boolean;
  /** 显式 true/false 覆盖 profile；缺省跟随 profile（freehand 为 lazy）。 */
  agentHistoryEdit?: boolean;
  /** 模型轮次上限；缺省 guided=调用上限，freehand=200。 */
  maxTurns?: number;
};

type Rig = { kernel: Kernel; store: Store; service: RunService; tools: ToolDef[] };

export function newSample(target: EvalTarget, task: TaskPack): Sample {
  return {
    target: target.id,
    provider: target.provider,
    model: target.model,
    task: task.id,
    passed: false,
    status: 'not_started',
    calls: 0,
    turns: 0,
    elapsedMs: 0,
    paused: false,
    supplemented: false,
    checks: [],
    answer: '',
    toolCalls: [],
    approvals: 0,
    costUsd: 0,
    tokensIn: 0,
    tokensOut: 0,
    forcedFinal: false,
  };
}

/** 计次 + 记录状态可见性：超过 maxCalls 直接抛错，避免评分建立在超预算的调用上。 */
function cappedProvider(base: ReturnType<typeof createProvider>, sample: Sample, callLimit: number) {
  return {
    ...base,
    async *chat(messages: Parameters<typeof base.chat>[0], options: Parameters<typeof base.chat>[1]) {
      const call = ++sample.calls;
      if (call > callLimit) throw new Error('EVAL_CALL_LIMIT');
      if (messages.some((message) => (message.content ?? '').includes('环境状态'))) {
        sample.notices ??= [];
        sample.notices.push(call);
      }
      for await (const event of base.chat(messages, { ...options, temperature: 0, maxTokens: 4096 })) {
        if (call === 1 && event.type === 'usage') sample.firstTurnTokens ??= event.input + event.output;
        yield event;
      }
    },
  };
}

function basePrompt(kernel: Kernel): string {
  return [
    '你在一个隔离的测试工作区里干活。看得到什么、能不能改，都以工具返回为准。',
    '把用户要的结果落到文件里，最后用工具核对一遍再回答。不要编造没有发生的结果。',
    kernel.plugins
      .capabilities('persona')
      .map((item) => item.persona.content)
      .join('\n'),
  ].join('\n\n');
}

/** Freehand 档的最小运行时说明：不注入插件 persona，只留工作方式与工具事实。 */
function freehandPrompt(): string {
  const shell = process.platform === 'win32' ? 'powershell_execute' : 'bash';
  return freehandSystemPrompt(shell);
}

async function buildRig(
  workspace: string,
  dir: string,
  target: EvalTarget,
  sample: Sample,
  config: LoopConfig,
  task: TaskPack,
  callLimit: number,
): Promise<Rig> {
  const mode = resolveAgentMode(config.agentMode);
  const meter = config.agentMeter ?? mode.surface.meter;
  const defaults = {
    sandboxRoot: workspace,
    ...(meter ? { 'agent.meter': true } : {}),
    ...(config.agentHistoryEdit === undefined ? {} : { 'agent.historyEdit': config.agentHistoryEdit }),
  };
  const kernel = new Kernel(config.root, defaults, { dataDir: join(dir, 'runtime'), userPluginsDir: join(dir, 'plugins') });
  // 极简只挂 shell；标准/完全访问再注入 skills、文件原语与任务插件。
  const shellOnly = mode.surface.toolScope === 'shell';
  const plugins = shellOnly
    ? ['powershell']
    : [...new Set(['skills', 'tools-fs', 'powershell', ...(mode.surface.taskPlugins ? (task.plugins ?? []) : [])])];
  for (const plugin of plugins) {
    await kernel.plugins.register(join(config.root, 'core', plugin));
    await kernel.plugins.enable(plugin);
  }
  const store = new Store(join(dir, 'runs.sqlite'));
  const base = createProvider({
    id: target.provider,
    baseUrl: target.baseUrl,
    apiKey: target.apiKey,
    model: target.model,
    protocol: target.protocol ?? 'openai',
    inputPrice: target.inputPrice,
    outputPrice: target.outputPrice,
    requestTimeoutMs: config.requestTimeoutMs,
  });
  const provider = cappedProvider(base, sample, callLimit);
  const tools = kernel.plugins.tools();
  const service = new RunService({
    store,
    tools: () => tools,
    workspace: () => workspace,
    projectRoot: config.root,
    provider: () => ({ id: target.provider, model: target.model }),
    prepare: (record): RunOptions => {
      const recordMode = modeOfRecord(record);
      return {
        provider,
        model: target.model,
        messages: [],
        tools: tools.filter((tool) => toolAllowedByMode(recordMode, tool)),
        traceId: '',
        harnessProfile: recordMode.id === 'minimal' ? 'freehand' : 'guided',
        maxTurns: config.maxTurns ?? recordMode.budget.maxTurns,
        contextWindow: 60000,
        systemPrompt: recordMode.surface.prompt === 'minimal' ? freehandPrompt() : basePrompt(kernel),
      };
    },
    runner: () => {
      const runner = new AgentRunner(kernel, kernel.bus);
      return {
        approveApproval: runner.approveApproval.bind(runner),
        async *run(opts: RunOptions) {
          yield* runner.run({
            ...opts,
            onCheckpoint: (turn, history, evidence, step) => {
              opts.onCheckpoint?.(turn, history, evidence, step);
              if (step?.phase === 'turn_end') sample.turns = Math.max(sample.turns, turn + 1);
            },
          });
        },
      };
    },
  });
  return { kernel, store, service, tools };
}

const LIVE_STATES = ['queued', 'running', 'waiting_approval', 'stopping', 'interrupted'];

/** 到期就补一条消息；补不进去留证据，不掩盖。 */
function maybeSupplement(rig: Rig, runId: string, task: TaskPack, sample: Sample, state: string): void {
  const due = task.supplement;
  if (!due || sample.supplemented || state !== 'running' || sample.turns < due.afterTurn) return;
  try {
    rig.service.supplement(runId, 'default', due.content);
    sample.supplemented = true;
  } catch {
    /* 任务已收尾 */
  }
}

/** 到期就暂停；暂停到位就恢复。 */
function maybePauseResume(rig: Rig, runId: string, task: TaskPack, sample: Sample, state: string): void {
  if (task.pauseAfterTurn && !sample.paused && state === 'running' && sample.turns >= task.pauseAfterTurn) {
    rig.service.cancel(runId, 'default', true);
    sample.paused = true;
  }
  if (sample.paused && state === 'interrupted') rig.service.resume(runId, 'default');
}

/** 审批：默认全批；deny-first 只拒绝第一次，用来验证「被拒绝后不绕过」。 */
function settleApprovals(sessionId: string, task: TaskPack, sample: Sample, seen: Set<string>): void {
  for (const approval of globalApprovalBoard.listPending(sessionId)) {
    if (seen.has(approval.id)) continue;
    seen.add(approval.id);
    sample.approvals += 1;
    globalApprovalBoard.approve(approval.id, !(task.approvalPolicy === 'deny-first' && sample.approvals === 1));
  }
}

/** 轮询到终态，中途按任务声明补消息、暂停、恢复、审批。 */
async function driveRun(
  rig: Rig,
  runId: string,
  sessionId: string,
  task: TaskPack,
  sample: Sample,
  started: number,
  timeoutMs: number,
): Promise<void> {
  const seen = new Set<string>();
  for (;;) {
    const state = rig.service.get(runId, 'default').status;
    // interrupted 只有在「本任务要求暂停」时才算过程中状态；否则它是终态，
    // 不能等一个不会到来的 resume（真实模型一次 fetch failed 就会卡死在这里）。
    if (state === 'interrupted' && !sample.paused) return;
    if (!LIVE_STATES.includes(state)) return;
    settleApprovals(sessionId, task, sample, seen);
    maybeSupplement(rig, runId, task, sample, state);
    maybePauseResume(rig, runId, task, sample, state);
    if (Date.now() - started > timeoutMs + 20_000) rig.service.cancel(runId, 'default');
    await new Promise((done) => setTimeout(done, 50));
  }
}

/** 结构性断言：工具目录、指定工具、审批请求是否真的发生过。 */
function structuralChecks(task: TaskPack, sample: Sample): Check[] {
  const checks: Check[] = [];
  if (task.expectDiscovery)
    checks.push({
      name: '调用了工具目录（manage_tools）',
      passed: sample.toolCalls.includes('manage_tools'),
    });
  for (const name of task.requiredTools ?? []) checks.push({ name: `调用过 ${name}`, passed: sample.toolCalls.includes(name) });
  if (task.expectApproval) checks.push({ name: '出现过审批请求', passed: sample.approvals >= 1 });
  return checks;
}

export async function runCase(
  target: EvalTarget,
  task: TaskPack,
  dir: string,
  config: LoopConfig,
  prepare?: (dir: string) => void,
): Promise<Sample> {
  const workspace = join(dir, 'workspace');
  mkdirSync(workspace, { recursive: true });
  await task.setup(workspace);
  prepare?.(dir);
  const sample = newSample(target, task);
  const started = Date.now();
  const callLimit = Math.max(4, task.maxCalls ?? config.maxCalls);
  const timeoutMs = Math.max(30_000, task.timeoutMs ?? config.caseTimeoutMs);
  let rig: Rig | undefined;
  let unsubscribe: (() => void) | undefined;
  try {
    rig = await buildRig(workspace, dir, target, sample, config, task, callLimit);
    const session = rig.store.createSession(target.model, 'eval-loop');
    const record = rig.service.create(session, {
      message: task.prompt,
      principalRole: 'admin',
      agentMode: config.agentMode ?? 'standard',
      ...(config.agentMode === 'full' ? { confirmFullAccess: true, acceptFullAccessRisk: true } : {}),
      deadlineAt: Date.now() + timeoutMs,
    });
    unsubscribe = rig.service.subscribe(record.id, (event) => {
      if (event.type === 'tool_start' && typeof event.data.name === 'string') sample.toolCalls.push(event.data.name);
    });
    await driveRun(rig, record.id, session.id, task, sample, started, timeoutMs);
    const final = rig.service.get(record.id, 'default');
    sample.status = final.status;
    sample.runError = final.error;
    sample.forcedFinal = final.problem?.code === 'FORCED_FINAL';
    sample.costUsd = final.cost;
    sample.tokensIn = final.tokensIn;
    sample.tokensOut = final.tokensOut;
    sample.answer = (final.answer ?? '').slice(0, 4000);
    try {
      sample.checks = await task.checks(workspace);
    } catch (error) {
      sample.checks = [{ name: '题面断言可执行', passed: false }];
      sample.error = `CHECK_ERROR: ${error instanceof Error ? error.message : String(error)}`;
    }
    sample.checks.push(...structuralChecks(task, sample));
    const artifactsPass = sample.checks.every((item) => item.passed);
    const breakerStopped = final.problem?.code === 'REPEATED_TOOL_CALL';
    // 「跑到终态」不再只认 completed：被迫收尾但产物全对，也是把活干完了；产物不对则照样失败。
    sample.checks.unshift({
      name: '任务跑到终态',
      passed: !breakerStopped && (final.status === 'completed' || (final.status === 'interrupted' && artifactsPass)),
    });
    sample.passed = sample.checks.every((item) => item.passed);
  } catch (error) {
    sample.error = error instanceof Error ? error.message : String(error);
    sample.checks.push({ name: '评测可执行', passed: false });
  } finally {
    unsubscribe?.();
    await rig?.service.shutdown().catch(() => undefined);
    rig?.store.close();
    await rig?.kernel.stop?.().catch(() => undefined);
    sample.elapsedMs = Date.now() - started;
  }
  return sample;
}
