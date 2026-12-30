/**
 * scripts/provider-compat-live.ts —— Wave 6.3 跨模型实机兼容矩阵（20 题固定工具契约集）
 *
 * 运行（凭据仅从环境变量读取，绝不写入代码/报告/git）：
 *   COMPAT_API_KEY=magpie node --import tsx scripts/provider-compat-live.ts
 * 可选环境变量：COMPAT_BASE_URL（默认 http://127.0.0.1:3425/v1）、COMPAT_TARGETS、COMPAT_ONLY_MODELS。
 */
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createProvider } from '../core/chat/provider';
import type { LLMMessage, ToolCall, ToolDef } from '../kernel/types';
import { COMPAT_CASES, SYSTEM_PROMPT, type SimTrace } from './provider-compat-cases';
import { buildFullMarkdown } from './provider-compat-markdown';
import { computeTargetStats } from './provider-compat-stats';
import {
  DEFAULT_TARGETS,
  dispatchToolCall,
  resolveTargets,
  runProtocolReplayBaselines,
  toolsForCase,
  type TargetSpec,
} from './provider-compat-runtime';

const BASE_URL = (process.env.COMPAT_BASE_URL || 'http://127.0.0.1:3425/v1').replace(/\/+$/, '');
const API_KEY = process.env.COMPAT_API_KEY || '';

interface CaseResult {
  id: string;
  category: string;
  title: string;
  passed: boolean;
  turns: number;
  elapsedMs: number;
  reason: string;
  failureCodes: string[];
  authBlocked?: boolean;
  repairedLabels: string[];
  nativeToolCallCount: number;
  schemaFailureCount: number;
  argsJsonFailureCount: number;
  responseSha256: string;
}

interface TargetReport {
  spec: TargetSpec;
  baseUrl: string;
  endpointStatus: 'ok' | 'endpoint_unreachable';
  date: string;
  totalCases: number;
  passedCases: number;
  successRate: number | null;
  authBlockedCases?: number;
  effectiveSuccessRate?: number | null;
  categoryRates: Record<string, { passed: number; total: number }>;
  typicalFailureCodes: Record<string, number>;
  measuredLabels: string[];
  combinedSha256: string;
  cases: CaseResult[];
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

type TurnOutcome = { ok: true; text: string; toolCalls: ToolCall[] } | { ok: false; error: string; errorCode: string };

function classifyModelError(err: unknown): { message: string; code: string; retryable: boolean } {
  const msg = err instanceof Error ? err.message : String(err);
  const statusMatch = /(\d{3})/.exec(msg);
  const status = statusMatch ? Number(statusMatch[1]) : 0;
  const rawCode = (err as { code?: string } | null)?.code || '';
  const isTimeout = (err as Error | null)?.name === 'AbortError' || rawCode === 'STREAM_INTERRUPTED' || msg.includes('超时');
  return {
    message: msg.slice(0, 240),
    code: status ? `MODEL_HTTP_${status}` : rawCode || (isTimeout ? 'REQUEST_TIMEOUT' : 'MODEL_TRANSPORT_ERROR'),
    retryable: status === 429 || status >= 500 || isTimeout,
  };
}

async function runOneTurn(
  provider: ReturnType<typeof createProvider>,
  model: string,
  messages: LLMMessage[],
  tools: ToolDef[],
): Promise<TurnOutcome> {
  let lastFail: TurnOutcome = { ok: false, error: '未执行', errorCode: 'MODEL_TRANSPORT_ERROR' };
  for (let attempt = 0; attempt < 3; attempt++) {
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), 90_000);
    let text = '';
    const toolCalls: ToolCall[] = [];
    try {
      for await (const ch of provider.chat(messages, { model, tools, maxTokens: 4096, temperature: 0.1, signal: ac.signal })) {
        if (ch.type === 'delta') text += ch.text;
        else if (ch.type === 'tool_call') toolCalls.push(ch.toolCall);
      }
      return { ok: true, text, toolCalls };
    } catch (err) {
      const info = classifyModelError(err);
      lastFail = { ok: false, error: info.message, errorCode: info.code };
      if (attempt < 2 && info.retryable) {
        await sleep(4000 * (attempt + 1));
        continue;
      }
      return lastFail;
    } finally {
      clearTimeout(timer);
    }
  }
  return lastFail;
}

function pushToolOutcome(
  tc: ToolCall,
  tools: ToolDef[],
  state: SimTrace,
  history: LLMMessage[],
  stats: { schemaFails: number; jsonFails: number },
): { repaired: string[]; code?: string; ok: boolean } {
  const d = dispatchToolCall(tc, tools, state);
  if (d.kind === 'schema') stats.schemaFails++;
  if (d.kind === 'json') stats.jsonFails++;
  state.calls.push({ name: tc.function.name, args: d.args, ok: d.ok, ...(d.code ? { errorCode: d.code } : {}) });
  history.push({ role: 'tool', tool_call_id: tc.id, content: d.payload });
  return { repaired: d.repaired, ...(d.code ? { code: d.code } : {}), ok: d.ok };
}

async function runSingleCase(
  provider: ReturnType<typeof createProvider>,
  model: string,
  testCase: (typeof COMPAT_CASES)[number],
): Promise<CaseResult> {
  const started = Date.now();
  const tools = toolsForCase(testCase.toolNames);
  const state: SimTrace = { calls: [], finalText: '', tags: [], scheduled: [], adminCalls: [], pagesRead: [], notes: [] };
  const history: LLMMessage[] = [
    { role: 'system', content: SYSTEM_PROMPT },
    { role: 'user', content: testCase.userPrompt },
  ];
  const failureCodes = new Set<string>();
  const repairedLabels = new Set<string>();
  const rawForHash: string[] = [];
  const stats = { schemaFails: 0, jsonFails: 0, nativeCalls: 0 };
  let turns = 0;

  for (let turn = 0; turn < testCase.maxTurns; turn++) {
    turns = turn + 1;
    const res = await runOneTurn(provider, model, history, tools);
    if (!res.ok) {
      failureCodes.add(res.errorCode);
      rawForHash.push(`ERR:${res.errorCode}:${res.error}`);
      break;
    }
    rawForHash.push(res.text, ...res.toolCalls.map((tc) => tc.function.arguments));
    state.finalText = res.text || state.finalText;
    if (!res.toolCalls.length) {
      if (/<\s*tool_call\b/i.test(res.text)) failureCodes.add('TEXT_PSEUDO_TOOL_CALL');
      break;
    }
    stats.nativeCalls += res.toolCalls.length;
    history.push({ role: 'assistant', content: res.text || null, tool_calls: res.toolCalls });
    for (const tc of res.toolCalls) {
      const out = pushToolOutcome(tc, tools, state, history, stats);
      for (const l of out.repaired) repairedLabels.add(l);
      if (out.code) failureCodes.add(out.code);
    }
  }
  const verdict = testCase.evaluate(state);
  return {
    id: testCase.id,
    category: testCase.category,
    title: testCase.title,
    passed: verdict.passed,
    turns,
    elapsedMs: Date.now() - started,
    reason: verdict.reason,
    failureCodes: [...failureCodes],
    repairedLabels: [...repairedLabels],
    nativeToolCallCount: stats.nativeCalls,
    schemaFailureCount: stats.schemaFails,
    argsJsonFailureCount: stats.jsonFails,
    responseSha256: createHash('sha256').update(rawForHash.join('\n---\n')).digest('hex'),
  };
}

function buildTargetReport(spec: TargetSpec, cases: CaseResult[]): TargetReport {
  const s = computeTargetStats(cases);
  return {
    spec,
    baseUrl: BASE_URL,
    endpointStatus: s.endpointStatus,
    date: new Date().toISOString().slice(0, 10),
    totalCases: s.totalCases,
    passedCases: s.passedCases,
    successRate: s.successRate,
    authBlockedCases: s.authBlockedCases,
    effectiveSuccessRate: s.effectiveSuccessRate,
    categoryRates: s.categoryRates,
    typicalFailureCodes: s.typicalFailureCodes,
    measuredLabels: s.measuredLabels,
    combinedSha256: s.combinedSha256,
    cases: s.cases,
  };
}

async function runTarget(spec: TargetSpec, onCase: (r: TargetReport, done: number) => void): Promise<TargetReport> {
  const provider = createProvider({
    id: spec.id,
    baseUrl: BASE_URL,
    apiKey: API_KEY,
    model: spec.model,
    protocol: spec.protocol,
    inputPrice: 0,
    outputPrice: 0,
    requestTimeoutMs: 90_000,
  } as Parameters<typeof createProvider>[0]);
  const cases: CaseResult[] = [];
  for (const tc of COMPAT_CASES) {
    const r = await runSingleCase(provider, spec.model, tc);
    cases.push(r);
    console.log(
      `[${spec.id}] ${r.id} ${r.passed ? 'PASS' : 'FAIL'} (${r.elapsedMs}ms) ${r.passed ? '' : r.reason} codes=${r.failureCodes.join(',')}`,
    );
    onCase(buildTargetReport(spec, cases), cases.length);
  }
  return buildTargetReport(spec, cases);
}

async function main() {
  if (!API_KEY) throw new Error('缺少环境变量 COMPAT_API_KEY');
  const targets = resolveTargets();
  const date = new Date().toISOString().slice(0, 10);
  const reportDir = join(process.cwd(), 'evals', 'reports');
  mkdirSync(reportDir, { recursive: true });
  const completed: TargetReport[] = [];
  const queue = [...targets];
  const flushPartial = (partial: TargetReport) => {
    const merged = [...completed.filter((r) => r.spec.id !== partial.spec.id), partial];
    merged.sort((a, b) => targets.findIndex((t) => t.id === a.spec.id) - targets.findIndex((t) => t.id === b.spec.id));
    writeFileSync(join(reportDir, `provider-compat-partial-${date}.json`), JSON.stringify(merged, null, 2));
  };
  await Promise.all(
    Array.from({ length: Math.min(2, queue.length) }, async () => {
      while (queue.length) {
        const next = queue.shift();
        if (!next) break;
        const rep = await runTarget(next, flushPartial);
        completed.push(rep);
        writeFileSync(join(reportDir, `provider-compat-${date}.json`), JSON.stringify(completed, null, 2));
      }
    }),
  );
  const allTargets = DEFAULT_TARGETS;
  const reportFile = join(reportDir, `provider-compat-${date}.json`);
  if (process.env.COMPAT_MERGE_EXISTING === '1' && existsSync(reportFile)) {
    const prev = JSON.parse(readFileSync(reportFile, 'utf8')) as TargetReport[];
    for (const item of prev) {
      if (!completed.some((c) => c.spec.id === item.spec.id)) completed.push(item);
    }
  }
  completed.sort((a, b) => allTargets.findIndex((t) => t.id === a.spec.id) - allTargets.findIndex((t) => t.id === b.spec.id));
  writeFileSync(reportFile, JSON.stringify(completed, null, 2));
  const baselines = await runProtocolReplayBaselines({ name: 'lookup_doc', arguments: '{"docId":"DOC-101"}' });
  writeFileSync(join(process.cwd(), 'docs', 'PROVIDER-COMPATIBILITY.md'), buildFullMarkdown(completed, baselines, BASE_URL, date), 'utf8');
  console.log(`报告已生成：docs/PROVIDER-COMPATIBILITY.md；协议回放 ${baselines.filter((b) => b.ok).length}/${baselines.length} 通过`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
