// evals/codemode/run-ab.ts —— Code-Mode 同模型 A/B 基准（对照臂：常规叶工具循环 vs 实验臂：启用 codemode）
// 运行：node --import tsx evals/codemode/run-ab.ts
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import type { ToolContext, ToolDef, ToolResult } from '../../kernel/types';
import { createCodeModeTool } from '../../core/code-mode/tool';
import { buildLeafTools, executeLeafTool, toOpenAiTools, type BenchContext } from './dataset';
import { buildLargeLeafTools } from './dataset-large';
import { SCENARIOS, type Scenario } from './scenarios';
import { LARGE_SCENARIOS } from './scenarios-large';
import { renderAbMarkdown } from './report-md';

const BASE_URL = process.env.CODEMODE_AB_BASE_URL ?? 'http://127.0.0.1:3425/v1';
const MODEL = process.env.CODEMODE_AB_MODEL ?? 'workbuddy/hy4.1-flash';
const MAX_TURNS = 18;

const SYSTEM_PROMPT =
  '你是一个严谨的数据处理助手。请使用提供的工具获取真实数据并按任务要求计算，不要凭空编造数值。完成计算后，最终回复只输出一个合法的 JSON 对象（不要输出 Markdown 代码块标记或额外解释）。';

interface ToolCallItem {
  id: string;
  type: string;
  function: { name: string; arguments: string };
}

interface ChatResponse {
  choices: Array<{ message: { role: string; content?: string | null; tool_calls?: ToolCallItem[] }; finish_reason?: string }>;
  usage?: {
    prompt_tokens?: number;
    completion_tokens?: number;
    prompt_tokens_details?: { cached_tokens?: number };
    completion_tokens_details?: { reasoning_tokens?: number };
  };
}

export interface TaskRunResult {
  scenarioId: string;
  arm: 'baseline' | 'code-mode';
  pass: boolean;
  llmTurns: number;
  modelToolCalls: number;
  physicalLeafCalls: number;
  codemodeCalls: number;
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  cachedTokens: number;
  durationMs: number;
  hitTurnLimit: boolean;
  answer: string;
}

function makeLocalInvoke(leafTools: ToolDef[], counters: { physicalLeafCalls: number }) {
  return async (name: string, args: unknown): Promise<unknown> => {
    counters.physicalLeafCalls += 1;
    const tool = leafTools.find((t) => t.name === name);
    if (!tool) return { ok: false, error: `工具不存在: ${name}`, failure: { code: 'NOT_FOUND', retryable: false, outcome: 'not_started' } };
    try {
      return (await tool.handler(args, { turn: 0 } as never)) as ToolResult;
    } catch (err) {
      return {
        ok: false,
        error: String((err as Error)?.message ?? err),
        failure: { code: 'EXEC_ERROR', retryable: false, outcome: 'unknown' },
      };
    }
  };
}

async function callChat(messages: unknown[], tools: unknown[], retries = 2): Promise<ChatResponse> {
  for (let attempt = 0; attempt <= retries; attempt += 1) {
    try {
      const resp = await fetch(`${BASE_URL}/chat/completions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ model: MODEL, temperature: 0, messages, tools }),
        signal: AbortSignal.timeout(120_000),
      });
      if (!resp.ok) throw new Error(`HTTP ${resp.status}: ${(await resp.text()).slice(0, 300)}`);
      return (await resp.json()) as ChatResponse;
    } catch (err) {
      if (attempt === retries) throw err;
      await new Promise((r) => setTimeout(r, 1500 * (attempt + 1)));
    }
  }
  throw new Error('unreachable');
}

function accumulateUsage(
  acc: { promptTokens: number; completionTokens: number; cachedTokens: number },
  usage: ChatResponse['usage'],
): void {
  acc.promptTokens += usage?.prompt_tokens ?? 0;
  acc.completionTokens += usage?.completion_tokens ?? 0;
  acc.cachedTokens += usage?.prompt_tokens_details?.cached_tokens ?? 0;
}

function extractJsonObject(text: string): Record<string, unknown> | null {
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start < 0 || end <= start) return null;
  try {
    return JSON.parse(text.slice(start, end + 1)) as Record<string, unknown>;
  } catch {
    return null;
  }
}

async function runArmToolCall(
  tc: ToolCallItem,
  arm: 'baseline' | 'code-mode',
  leafTools: ToolDef[],
  counters: { physicalLeafCalls: number; codemodeCalls: number },
): Promise<string> {
  if (arm === 'code-mode' && tc.function.name === 'codemode') {
    counters.codemodeCalls += 1;
    let args: Record<string, unknown> = {};
    try {
      args = JSON.parse(tc.function.arguments || '{}') as Record<string, unknown>;
    } catch {
      return JSON.stringify({ ok: false, error: 'codemode 参数 JSON 解析失败' });
    }
    const cm = createCodeModeTool({ listTools: () => leafTools });
    const res = (await cm.handler(args, {
      turn: 0,
      invoke: makeLocalInvoke(leafTools, counters),
    } as unknown as ToolContext)) as ToolResult;
    const shaped = res.ok ? res.data : { ok: false, error: res.error, failure: res.failure };
    return JSON.stringify(shaped);
  }
  counters.physicalLeafCalls += 1;
  return executeLeafTool(leafTools, tc.function.name, tc.function.arguments);
}

export async function runScenarioForArm(
  scenario: Scenario,
  arm: 'baseline' | 'code-mode',
  suite: 'standard' | 'large' = 'standard',
): Promise<TaskRunResult> {
  const bench: BenchContext = { summaryWrites: [] };
  const leafTools = suite === 'large' ? buildLargeLeafTools(bench) : buildLeafTools(bench);
  const codemodeStub: ToolDef = createCodeModeTool({ listTools: () => leafTools });
  const openAiTools = toOpenAiTools(arm === 'baseline' ? leafTools : [...leafTools, codemodeStub]);
  const messages: unknown[] = [
    { role: 'system', content: SYSTEM_PROMPT },
    { role: 'user', content: scenario.prompt },
  ];
  const usage = { promptTokens: 0, completionTokens: 0, cachedTokens: 0 };
  const counters = { physicalLeafCalls: 0, codemodeCalls: 0 };
  let modelToolCalls = 0;
  let lastText = '';
  let hitTurnLimit = true;
  let turnCount = 0;
  const started = Date.now();

  for (let turn = 0; turn < MAX_TURNS; turn += 1) {
    const data = await callChat(messages, openAiTools);
    turnCount += 1;
    accumulateUsage(usage, data.usage);
    const msg = data.choices?.[0]?.message;
    if (!msg) break;
    lastText = String(msg.content ?? '');
    if (!msg.tool_calls?.length) {
      hitTurnLimit = false;
      break;
    }
    messages.push({ role: 'assistant', content: msg.content ?? null, tool_calls: msg.tool_calls });
    for (const tc of msg.tool_calls) {
      modelToolCalls += 1;
      const content = await runArmToolCall(tc, arm, leafTools, counters);
      messages.push({ role: 'tool', tool_call_id: tc.id, content });
    }
  }

  const parsed = extractJsonObject(lastText) ?? {};
  return {
    scenarioId: scenario.id,
    arm,
    pass: scenario.verify(parsed, bench),
    llmTurns: turnCount,
    modelToolCalls,
    physicalLeafCalls: counters.physicalLeafCalls,
    codemodeCalls: counters.codemodeCalls,
    promptTokens: usage.promptTokens,
    completionTokens: usage.completionTokens,
    totalTokens: usage.promptTokens + usage.completionTokens,
    cachedTokens: usage.cachedTokens,
    durationMs: Date.now() - started,
    hitTurnLimit,
    answer: lastText.slice(0, 300),
  };
}

function mean(nums: number[]): number {
  return nums.length ? Math.round((nums.reduce((s, n) => s + n, 0) / nums.length) * 10) / 10 : 0;
}

function summarizeArm(results: TaskRunResult[]) {
  return {
    passCount: results.filter((r) => r.pass).length,
    total: results.length,
    passRate: Math.round((results.filter((r) => r.pass).length / results.length) * 1000) / 1000,
    avgLlmTurns: mean(results.map((r) => r.llmTurns)),
    avgModelToolCalls: mean(results.map((r) => r.modelToolCalls)),
    avgPhysicalLeafCalls: mean(results.map((r) => r.physicalLeafCalls)),
    avgPromptTokens: mean(results.map((r) => r.promptTokens)),
    avgCompletionTokens: mean(results.map((r) => r.completionTokens)),
    avgTotalTokens: mean(results.map((r) => r.totalTokens)),
    totalTokens: results.reduce((s, r) => s + r.totalTokens, 0),
    avgDurationMs: mean(results.map((r) => r.durationMs)),
  };
}

async function runSuite(scenarios: Scenario[], suite: 'standard' | 'large') {
  const results: TaskRunResult[] = [];
  for (const scenario of scenarios) {
    const base = await runScenarioForArm(scenario, 'baseline', suite);
    const cm = await runScenarioForArm(scenario, 'code-mode', suite);
    results.push(base, cm);
    console.log(
      `[${suite}] ${scenario.id} | baseline pass=${base.pass} turns=${base.llmTurns} tok=${base.totalTokens} | codemode pass=${cm.pass} turns=${cm.llmTurns} tok=${cm.totalTokens} cmCalls=${cm.codemodeCalls}`,
    );
  }
  const baseline = summarizeArm(results.filter((r) => r.arm === 'baseline'));
  const codeMode = summarizeArm(results.filter((r) => r.arm === 'code-mode'));
  const summary = {
    generatedAt: new Date().toISOString(),
    provider: 'magpie',
    model: MODEL,
    baseUrl: BASE_URL,
    temperature: 0,
    maxTurns: MAX_TURNS,
    repeatsPerScenario: 1,
    baseline,
    codeMode,
    deltas: {
      totalTokensPct: Math.round(((codeMode.avgTotalTokens - baseline.avgTotalTokens) / baseline.avgTotalTokens) * 1000) / 10,
      llmTurnsPct: Math.round(((codeMode.avgLlmTurns - baseline.avgLlmTurns) / baseline.avgLlmTurns) * 1000) / 10,
      passRateDiff: Math.round((codeMode.passRate - baseline.passRate) * 1000) / 1000,
    },
  };
  console.log(`SUITE_SUMMARY ${suite}`, JSON.stringify(summary));
  return { summary, results };
}

async function main() {
  const only = process.argv.find((a) => a.startsWith('--suite='))?.slice('--suite='.length) ?? 'all';
  const standard = only === 'all' || only === 'standard' ? await runSuite(SCENARIOS, 'standard') : undefined;
  const large = only === 'all' || only === 'large' ? await runSuite(LARGE_SCENARIOS, 'large') : undefined;
  const outBase = new URL('../codemode-ab-magpie-hy41-flash-2026-12-30.json', import.meta.url);
  const prev = existsSync(outBase) ? (JSON.parse(readFileSync(outBase, 'utf8')) as typeof payload) : {};
  const merged = { standard: standard ?? prev.standard, large: large ?? prev.large };
  writeFileSync(outBase, `${JSON.stringify(merged, null, 2)}\n`, 'utf8');
  if (merged.standard && merged.large) {
    const mdPath = new URL('../codemode-ab-magpie-hy41-flash-2026-12-30.md', import.meta.url);
    writeFileSync(mdPath, renderAbMarkdown(merged.standard, merged.large), 'utf8');
  }
}

if (process.argv[1] && import.meta.url.endsWith(process.argv[1].replaceAll('\\', '/').split('/').pop() ?? '')) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
