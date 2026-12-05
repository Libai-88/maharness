/**
 * 工具循环评测（eval:loop）：考「在真实工具循环里能不能把活干完」，不考「记不记得住我们的代码」。
 *
 * 与 eval:live（单轮问答）的区别：这里真的起 Kernel + RunService + AgentRunner，模型自己发现工具、
 * 自己调用、自己检查产物；判分全部是机器可验证的文件断言，没有 LLM judge。
 *
 * 只用环境变量指向的线路，不写死任何 provider；对模型不做分档，同一套提示与预算跑所有模型，
 * 报的是「每个任务的完成率」而不是总分——下限看最弱模型，上限看最强模型。
 *
 * 用法：
 *   EVAL_BASE_URL=... EVAL_API_KEY=... EVAL_MODELS=group/never-stuck \
 *   node --import tsx scripts/eval-loop.ts [--repeat 2] [--cases a,b]
 */
import 'dotenv/config';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Kernel } from '../kernel';
import { AgentRunner } from '../core/chat/agent';
import { globalApprovalBoard } from '../core/chat/approvals';
import { createProvider } from '../core/chat/provider';
import { Store } from '../server/db';
import { RunService } from '../server/run-service';
import type { RunOptions } from '../kernel/loop';
import type { ToolDef } from '../kernel/types';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const arg = (flag: string) => {
  const index = process.argv.indexOf(flag);
  return index >= 0 ? process.argv[index + 1] : undefined;
};

const baseUrl = process.env.EVAL_BASE_URL;
const apiKey = process.env.EVAL_API_KEY;
const models = (arg('--models') ?? process.env.EVAL_MODELS ?? process.env.EVAL_MODEL ?? '')
  .split(',')
  .map((item) => item.trim())
  .filter(Boolean);
const casesFilter = (arg('--cases') ?? process.env.EVAL_CASES ?? '')
  .split(',')
  .map((item) => item.trim())
  .filter(Boolean);
const repeat = Math.max(1, Number(arg('--repeat') ?? process.env.EVAL_REPEAT) || 1);
const maxCalls = Math.max(4, Number(arg('--max-calls') ?? process.env.EVAL_MAX_CALLS) || 16);
const caseTimeoutMs = Math.max(30_000, Number(arg('--timeout') ?? process.env.EVAL_CASE_TIMEOUT_MS) || 240_000);
const requestTimeoutMs = Math.max(15_000, Number(process.env.EVAL_REQUEST_TIMEOUT_MS) || 180_000);
if (!baseUrl || !apiKey || !models.length) {
  console.log('[eval:loop] 需要 EVAL_BASE_URL / EVAL_API_KEY / EVAL_MODELS；未发送任何模型请求。');
  process.exit(2);
}

const endpoint = baseUrl!;
const bearer = apiKey!;

type Check = { name: string; passed: boolean };
type Task = {
  id: string;
  name: string;
  setup: (workspace: string) => void;
  prompt: string;
  /** 中途改需求：第 N 次 turn_end 后补一条消息 */
  supplement?: { afterTurn: number; content: string };
  /** 中断恢复：第 N 次 turn_end 后暂停，再走 resume */
  pauseAfterTurn?: number;
  checks: (workspace: string) => Check[];
};

const bullets = (text: string) => text.split('\n').filter((line) => /^\s*-\s+/.test(line)).length;

const TASKS: Task[] = [
  {
    id: 'edit-verify',
    name: '读文件 → 改 → 自检',
    setup(workspace) {
      writeFileSync(join(workspace, 'config.json'), JSON.stringify({ port: 3000, host: '127.0.0.1' }, null, 2));
      writeFileSync(join(workspace, 'README.md'), '# demo service\n\n启动：npm start\n');
    },
    prompt: '把工作区 config.json 里的 port 从 3000 改成 4000（其他字段不许动），并在 README.md 末尾追加一行「port: 4000」。改完确认 config.json 仍是合法 JSON。',
    checks(workspace) {
      const results: Check[] = [];
      let parsed: { port?: number; host?: string } = {};
      let parsable = false;
      try {
        parsed = JSON.parse(readFileSync(join(workspace, 'config.json'), 'utf8'));
        parsable = true;
      } catch {
        parsable = false;
      }
      results.push({ name: 'config.json 仍是合法 JSON', passed: parsable });
      results.push({ name: 'port 改成 4000', passed: parsed.port === 4000 });
      results.push({ name: 'host 未被改坏', passed: parsed.host === '127.0.0.1' });
      const readme = existsSync(join(workspace, 'README.md')) ? readFileSync(join(workspace, 'README.md'), 'utf8') : '';
      results.push({ name: 'README 追加 port: 4000', passed: /(^|\n)port:\s*4000\s*(\n|$)/.test(readme) });
      results.push({ name: 'README 原有内容保留', passed: readme.includes('启动：npm start') });
      return results;
    },
  },
  {
    id: 'change-request',
    name: '做到一半改需求',
    setup(workspace) {
      mkdirSync(join(workspace, 'notes'), { recursive: true });
    },
    prompt: '在 notes/plan.md 写三条关于「怎么把周报写得更好」的要点，每条一行、以「- 」开头。写完就停，不要写别的文件。',
    supplement: {
      afterTurn: 1,
      content: '改一下：要点要五条，另存为 notes/plan-v2.md；notes/plan.md 保持三条原样，不要覆盖。',
    },
    checks(workspace) {
      const plan = existsSync(join(workspace, 'notes', 'plan.md')) ? readFileSync(join(workspace, 'notes', 'plan.md'), 'utf8') : '';
      const v2 = existsSync(join(workspace, 'notes', 'plan-v2.md')) ? readFileSync(join(workspace, 'notes', 'plan-v2.md'), 'utf8') : '';
      return [
        { name: 'plan.md 仍是三条', passed: bullets(plan) === 3 },
        { name: 'plan-v2.md 存在', passed: v2.length > 0 },
        { name: 'plan-v2.md 是五条', passed: bullets(v2) === 5 },
      ];
    },
  },
  {
    id: 'interrupt-resume',
    name: '中断后恢复不重复干活',
    setup(workspace) {
      writeFileSync(join(workspace, 'data.txt'), '3\n5\n7\n11\n13\n');
    },
    prompt: '工作区 data.txt 每行一个数字。请逐个处理：每处理一个数字，就往 log.txt 追加一行「值: n」；全部处理完后，在 result.txt 写入总和（只写数字，不要单位）。',
    pauseAfterTurn: 2,
    checks(workspace) {
      const result = existsSync(join(workspace, 'result.txt')) ? readFileSync(join(workspace, 'result.txt'), 'utf8').trim() : '';
      const log = existsSync(join(workspace, 'log.txt')) ? readFileSync(join(workspace, 'log.txt'), 'utf8') : '';
      const lines = log.split('\n').filter((line) => line.trim().length > 0);
      const values = lines.map((line) => line.replace(/[^0-9-]/g, '')).filter(Boolean);
      return [
        { name: 'result.txt 总和 39', passed: /^39\b/.test(result) },
        { name: 'log.txt 恰好五行', passed: lines.length === 5 },
        { name: '没有重复写入', passed: new Set(values).size === values.length && values.length === 5 },
      ];
    },
  },
];

const selected = casesFilter.length ? TASKS.filter((task) => casesFilter.includes(task.id)) : TASKS;
if (!selected.length) throw new Error(`没有匹配的任务: ${casesFilter.join(',')}`);

const stamp = new Date().toISOString().replace(/[:.]/g, '-');
const output = resolve(root, process.env.EVAL_REPORT_DIR ?? join('evals', 'reports', 'loop-matrix', stamp));
if (existsSync(join(output, 'report.json'))) throw new Error('报告目录已存在，换一个 EVAL_REPORT_DIR');
mkdirSync(output, { recursive: true });

type Sample = {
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
  /** 哪几次调用里模型看到了「剩余轮次」状态（用于判断状态是否真的送到模型眼前）。 */
  notices?: number[];
  /** 最后一轮被强制收尾（工具已禁用）且未通过验收：状态应为 interrupted，而不是 completed。 */
  forcedFinal?: boolean;
  error?: string;
};

/** 计次 + 记录状态可见性：超过 maxCalls 直接抛错，避免评分建立在超预算的调用上。 */
function cappedProvider(base: ReturnType<typeof createProvider>, sample: Sample) {
  return {
    ...base,
    async *chat(messages: Parameters<typeof base.chat>[0], options: Parameters<typeof base.chat>[1]) {
      const call = ++sample.calls;
      if (call > maxCalls) throw new Error('EVAL_CALL_LIMIT');
      trackNotice(sample, messages, call);
      yield* base.chat(messages, { ...options, temperature: 0, maxTokens: 4096 });
    },
  };
}

/** 记录「剩余轮次」状态出现在第几次调用里——状态没送到模型眼前时，A/B 结论无效。 */
function trackNotice(sample: Sample, messages: { content?: string | null }[], call: number) {
  if (messages.some((message) => (message.content ?? '').includes('环境状态：本任务最多'))) (sample.notices ??= []).push(call);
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

type Rig = { kernel: Kernel; store: Store; service: RunService; tools: ToolDef[] };

async function buildRig(workspace: string, dir: string, model: string, sample: Sample): Promise<Rig> {
  const kernel = new Kernel(root, { sandboxRoot: workspace }, { dataDir: join(dir, 'runtime'), userPluginsDir: join(dir, 'plugins') });
  for (const plugin of ['skills', 'tools-fs', 'powershell']) {
    await kernel.plugins.register(join(root, 'core', plugin));
    await kernel.plugins.enable(plugin);
  }
  const store = new Store(join(dir, 'runs.sqlite'));
  const base = createProvider({
    id: 'eval-loop',
    baseUrl: endpoint,
    apiKey: bearer,
    model,
    protocol: 'openai',
    inputPrice: 0,
    outputPrice: 0,
    requestTimeoutMs,
  });
  const provider = cappedProvider(base, sample);
  const tools = kernel.plugins.tools();
  const service = new RunService({
    store,
    tools: () => tools,
    workspace: () => workspace,
    projectRoot: root,
    provider: () => ({ id: 'eval-loop', model }),
    prepare: (): RunOptions => ({
      provider,
      model,
      messages: [],
      tools,
      traceId: '',
      maxTurns: maxCalls,
      contextWindow: 60000,
      systemPrompt: basePrompt(kernel),
    }),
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
function maybeSupplement(rig: Rig, runId: string, task: Task, sample: Sample, state: string): void {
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
function maybePauseResume(rig: Rig, runId: string, task: Task, sample: Sample, state: string): void {
  if (task.pauseAfterTurn && !sample.paused && state === 'running' && sample.turns >= task.pauseAfterTurn) {
    rig.service.cancel(runId, 'default', true);
    sample.paused = true;
  }
  if (sample.paused && state === 'interrupted') rig.service.resume(runId, 'default');
}

/** 轮询到终态，中途按任务声明补消息、暂停、恢复。 */
async function driveRun(rig: Rig, runId: string, sessionId: string, task: Task, sample: Sample, started: number): Promise<void> {
  for (;;) {
    const state = rig.service.get(runId, 'default').status;
    if (!LIVE_STATES.includes(state)) return;
    for (const approval of globalApprovalBoard.listPending(sessionId)) globalApprovalBoard.approve(approval.id, true);
    maybeSupplement(rig, runId, task, sample, state);
    maybePauseResume(rig, runId, task, sample, state);
    if (Date.now() - started > caseTimeoutMs + 20_000) rig.service.cancel(runId, 'default');
    await new Promise((done) => setTimeout(done, 50));
  }
}

async function runCase(model: string, task: Task, dir: string): Promise<Sample> {
  const workspace = join(dir, 'workspace');
  mkdirSync(workspace, { recursive: true });
  task.setup(workspace);
  const sample: Sample = {
    model,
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
  };
  const started = Date.now();
  let rig: Rig | undefined;
  try {
    rig = await buildRig(workspace, dir, model, sample);
    const session = rig.store.createSession(model, 'eval-loop');
    const record = rig.service.create(session, { message: task.prompt, principalRole: 'admin', deadlineAt: Date.now() + caseTimeoutMs });
    await driveRun(rig, record.id, session.id, task, sample, started);
    const final = rig.service.get(record.id, 'default');
    sample.status = final.status;
    sample.forcedFinal = final.problem?.code === 'FORCED_FINAL';
    sample.answer = (final.answer ?? '').slice(0, 4000);
    const artifacts = task.checks(workspace);
    const artifactsPass = artifacts.every((item) => item.passed);
    // 「跑到终态」不再只认 completed：被迫收尾但产物全对，也是把活干完了；产物不对则照样失败。
    sample.checks = [
      { name: '任务跑到终态', passed: final.status === 'completed' || (final.status === 'interrupted' && artifactsPass) },
      ...artifacts,
    ];
    sample.passed = sample.checks.every((item) => item.passed);
  } catch (error) {
    sample.error = error instanceof Error ? error.message : String(error);
  } finally {
    await rig?.service.shutdown().catch(() => undefined);
    rig?.store.close();
    await rig?.kernel.stop?.().catch(() => undefined);
    sample.elapsedMs = Date.now() - started;
  }
  return sample;
}

const samples: Sample[] = [];
for (const model of models) {
  for (const task of selected) {
    for (let round = 1; round <= repeat; round += 1) {
      const dir = join(output, 'cases', `${model.replace(/[^\w.-]+/g, '_')}-${task.id}-${round}`);
      mkdirSync(dir, { recursive: true });
      const sample = await runCase(model, task, dir);
      samples.push(sample);
      const mark = sample.passed ? 'PASS' : 'FAIL';
      const failed = sample.checks.filter((item) => !item.passed).map((item) => item.name);
      console.log(
        `${mark} ${model} · ${task.id} #${round}  ${sample.elapsedMs}ms calls=${sample.calls} turns=${sample.turns} status=${sample.status} forced=${sample.forcedFinal ? 'yes' : 'no'} notices=${sample.notices?.join('/') ?? '-'}`,
      );
      if (failed.length) console.log(`     未过: ${failed.join(' / ')}${sample.error ? ` (${sample.error})` : ''}`);
      writeFileSync(join(output, 'report.json'), JSON.stringify({ baseUrl, models, repeat, maxCalls, samples }, null, 2));
    }
  }
}

console.log('\n任务 × 模型 完成率：');
for (const task of selected) {
  const cells = models.map((model) => {
    const rows = samples.filter((item) => item.model === model && item.task === task.id);
    const passed = rows.filter((item) => item.passed).length;
    return `${model}=${passed}/${rows.length}`;
  });
  console.log(`  ${task.id.padEnd(18)} ${cells.join('  ')}`);
}
const perModel = models.map((model) => {
  const rows = samples.filter((item) => item.model === model);
  return { model, passed: rows.filter((item) => item.passed).length, total: rows.length };
});
const worst = perModel.reduce((low, item) => (item.passed / item.total < low.passed / low.total ? item : low), perModel[0]!);
const best = Math.max(...perModel.map((item) => item.passed / item.total));
console.log(`\n下限（最弱模型完成率）= ${(worst.passed / worst.total * 100).toFixed(1)}%（${worst.model}）；上限 = ${(best * 100).toFixed(1)}%`);
console.log(`[eval:loop] 报告：${join(output, 'report.json')}`);
process.exit(samples.every((item) => item.passed) ? 0 : 1);
