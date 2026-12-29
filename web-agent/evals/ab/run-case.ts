/**
 * evals/ab/run-case.ts —— A/B 单样本执行器：同一 RunOptions / 同一工具集 / 同一判分，只替换 AgentLoop 实例。
 */
import { mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { Kernel } from '../../kernel';
import { AgentRunner } from '../../core/chat/agent';
import { ApprovalBoard } from '../../core/chat/approvals';
import { createProvider } from '../../core/chat/provider';
import type { AgentMode } from '../../core/chat/mode-policy';
import type { AgentEvent, AgentLoop, RunOptions } from '../../kernel/loop';
import type { ProviderDef } from '../../kernel/types';
import { ReferenceLoop } from '../reference-loop';
import type { TaskPack } from '../tasks/types';
import type { EvalTarget } from '../loop/targets';
import type { AbArmId, AbArmSample, TokenBreakdown } from './metrics';

export interface AbCaseConfig {
  root: string;
  target: EvalTarget;
  arm: AbArmId;
  task: TaskPack;
  maxCalls: number;
  caseTimeoutMs: number;
  agentMode: AgentMode;
  dir: string;
  /** 离线回放冒烟可注入自定义 provider（需 yield usage chunk 供统一计量）；默认走 createProvider(target)。 */
  providerFactory?: () => ProviderDef;
}

interface Meter {
  calls: number;
  tokens: TokenBreakdown;
  costUsd: number;
  error?: string;
}

function wrapMeter(base: ProviderDef, meter: Meter, callLimit: number, inputPrice?: number, outputPrice?: number): ProviderDef {
  const priceIn = inputPrice ?? base.models?.find((m) => m.modelId === base.defaultModel)?.priceIn ?? base.prices?.in;
  const priceOut = outputPrice ?? base.models?.find((m) => m.modelId === base.defaultModel)?.priceOut ?? base.prices?.out;
  return {
    ...base,
    async *chat(messages: Parameters<ProviderDef['chat']>[0], options: Parameters<ProviderDef['chat']>[1]) {
      const call = ++meter.calls;
      if (call > callLimit) throw new Error('EVAL_CALL_LIMIT');
      for await (const chunk of base.chat(messages, { ...options, temperature: 0, maxTokens: 4096 })) {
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
  if (arm === 'mainloop') {
    const runner = new AgentRunner(kernel, kernel.bus, board);
    return { run: (opts) => runner.run(opts), approve: (id, ok) => runner.approveApproval(id, ok) };
  }
  const ref: AgentLoop = new ReferenceLoop(kernel as never, board);
  return {
    run: (opts) => ref.run(opts),
    approve: (id, ok) => (ref as unknown as { approveApproval(id: string, ok: boolean): boolean }).approveApproval(id, ok),
  };
}

const AB_SYSTEM_PROMPT = '你在一个隔离测试工作区中完成用户任务。用工具核实事实与落盘产物，不编造未执行的结果；完成后直接给出简明答案。';

function runOptions(
  arm: AbArmId,
  cfg: AbCaseConfig,
  provider: ProviderDef,
  tools: ToolDef[],
  workspace: string,
  signal: AbortSignal,
): RunOptions {
  return {
    provider,
    model: cfg.target.model,
    messages: [{ role: 'user', content: cfg.task.prompt }],
    tools,
    systemPrompt: AB_SYSTEM_PROMPT,
    sandboxRoot: workspace,
    traceId: `ab-${arm}-${cfg.task.id}-${Date.now()}`,
    maxTurns: Math.max(cfg.task.maxCalls ?? cfg.maxCalls, 4),
    contextWindow: 60000,
    signal,
  };
}

async function consumeEvents(
  gen: AsyncGenerator<AgentEvent>,
  loop: { approve(id: string, ok: boolean): boolean },
  cfg: AbCaseConfig,
  trace: Record<string, unknown>[],
): Promise<{ answer: string; toolCalls: string[]; approvals: number; completed: boolean; status: string; error?: string }> {
  const toolCalls: string[] = [];
  let answer = '';
  let approvals = 0;
  let completed = false;
  let status = 'running';
  let error: string | undefined;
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
  return { answer, toolCalls, approvals, completed, status, error };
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
    const tools = kernel.plugins.tools();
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
    const provider = wrapMeter(base, meter, callLimit, cfg.target.inputPrice, cfg.target.outputPrice);
    const loop = createLoop(cfg.arm, kernel);
    const res = await consumeEvents(loop.run(runOptions(cfg.arm, cfg, provider, tools, workspace, ctrl.signal)), loop, cfg, trace);
    const checks = await safeChecks(cfg.task, workspace);
    for (const name of cfg.task.requiredTools ?? []) checks.push({ name: `调用过 ${name}`, passed: res.toolCalls.includes(name) });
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
