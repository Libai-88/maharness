/**
 * P2.1 生成式 UI 发现率复核：30 条真实任务，记录模型是否主动发现并调用 present_view。
 *
 * 这是“发现”测量，不是文本质量评测：任务里不出现工具名，模型可以合理地回答纯文本。
 * 无 --live 时只做本地检查、不发模型请求；有 --live 时才会创建临时会话并消费真实 token。
 *
 * 用法：
 *   npm run eval:genui:discovery -- --live --limit 8
 *   npm run eval:genui:discovery -- --live --ids rv-04-config-diff --tool-names manage_tools,present_view --trace
 *   npm run eval:genui:discovery -- --live --model auto/deepseek-v4-pro --provider magpie-99t6
 *   npm run eval:genui:discovery -- --live --label 247-token-r2 --report evals/reports/genui-discovery/xxx.json
 *
 * 报告记录工具调用、成功渲染并可回放的视图及任务完成状态。
 */
import 'dotenv/config';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { GENUI_DISCOVERY_CASES, type GenUiDiscoveryCase } from '../evals/genui-cases';
import { validateViewPayload } from '../core/present/validate';

interface RunInfo {
  id: string;
  status: string;
  answer?: string;
  error?: string;
  tokensIn?: number;
  tokensOut?: number;
  cost?: number;
}

interface CaseResult {
  id: string;
  category: string;
  expectedRecipe?: string;
  discovered: boolean;
  replayable: boolean;
  recipe?: string;
  status: string;
  /** 只有 status=completed 才算严格命中；避免把中断前已调用算成完整发现。 */
  completed: boolean;
  durationMs: number;
  error?: string;
  answerChars: number;
  /** 工具名序列，只用于诊断发现路径，不记录参数与回答正文。 */
  tools?: string[];
}

const args = process.argv.slice(2);
const option = (name: string): string | undefined => {
  const index = args.indexOf(name);
  return index >= 0 ? args[index + 1] : undefined;
};
const has = (name: string): boolean => args.includes(name);

const rootDir = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const baseUrl = (option('--base-url') ?? process.env.MAHARNESS_BASE_URL ?? 'http://localhost:3000').replace(/\/$/, '');
const token = process.env.MAHARNESS_API_TOKEN ?? '';
const tenant = process.env.MAHARNESS_TENANT ?? '';
const model = option('--model') ?? process.env.GENUI_EVAL_MODEL ?? '';
const provider = option('--provider') ?? process.env.GENUI_EVAL_PROVIDER ?? '';
const timeoutMs = Math.max(10_000, Number(process.env.GENUI_EVAL_TIMEOUT_MS ?? 240_000));
const limit = Math.max(1, Math.min(30, Math.trunc(Number(option('--limit')) || 30)));
const approveReadOnly = has('--approve-read-only');
const traceTools = has('--trace');
const toolNames = option('--tool-names')
  ?.split(',')
  .map((name) => name.trim())
  .filter(Boolean);
const label = option('--label')?.trim();
const caseIds = option('--ids')
  ?.split(',')
  .map((id) => id.trim())
  .filter(Boolean);
const selected = caseIds?.length
  ? GENUI_DISCOVERY_CASES.filter((item) => caseIds.includes(item.id))
  : option('--case')
    ? GENUI_DISCOVERY_CASES.filter((item) => item.id === option('--case'))
    : GENUI_DISCOVERY_CASES.slice(0, limit);

if (!has('--live')) {
  console.log(`[genui:discovery] 已加载 ${GENUI_DISCOVERY_CASES.length} 条任务；未发送模型请求。`);
  console.log('[genui:discovery] 需要真实测量时加 --live（会创建临时会话并消耗 token）。');
  process.exit(0);
}
if (!selected.length) {
  console.error('[genui:discovery] 没有匹配的任务');
  process.exit(2);
}
if (approveReadOnly) {
  console.log('[genui:discovery] 已启用 --approve-read-only：只自动批准只读 powershell/read_file 等，写工具仍拒绝。');
}

const headers: Record<string, string> = { 'Content-Type': 'application/json' };
if (token) headers['x-maharness-token'] = token;
if (tenant) headers['x-maharness-tenant'] = tenant;

async function api<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(`${baseUrl}${path}`, {
    ...init,
    headers: { ...headers, ...(init?.headers as Record<string, string> | undefined) },
  });
  if (!response.ok) {
    let message = `HTTP ${response.status}`;
    try {
      const body = (await response.json()) as { error?: string };
      if (body.error) message = body.error;
    } catch {
      /* ignore */
    }
    throw new Error(message);
  }
  return response.json() as Promise<T>;
}

function parseToolRecipe(argsValue: unknown): string | undefined {
  if (!argsValue || typeof argsValue !== 'object' || Array.isArray(argsValue)) return undefined;
  const recipe = (argsValue as Record<string, unknown>).recipe;
  return typeof recipe === 'string' ? recipe : undefined;
}

function readOnlyCommand(data: Record<string, unknown>): boolean {
  if (String(data.name) !== 'powershell_execute') {
    return ['read_file', 'list_dir', 'glob', 'grep'].includes(String(data.name));
  }
  const summary = String(data.summary ?? '');
  const raw = summary.match(/参数:\s*(\{[\s\S]*\})\s*$/)?.[1];
  let command = '';
  if (raw) {
    try {
      const parsed = JSON.parse(raw) as Record<string, unknown>;
      command = typeof parsed.command === 'string' ? parsed.command : '';
    } catch {
      return false;
    }
  }
  if (!command.trim()) return false;
  // 自动批准只接受单条只读命令；重定向、管道和串联命令都可能夹带写入。
  if (/[;&|<>]/.test(command)) return false;
  if (
    /(Set-Content|Out-File|Remove-Item|New-Item|Move-Item|Copy-Item|Start-Process|Invoke-|curl|wget|npm\s|node\s|python\s)/i.test(command)
  ) {
    return false;
  }
  return /^(git|Get-ChildItem|Get-Content|Get-Location|Get-ChildItem|Select-String|Test-Path|rg|Write-Output)\b/i.test(command);
}

async function answerApproval(data: Record<string, unknown>): Promise<void> {
  const id = typeof data.approvalId === 'string' ? data.approvalId : '';
  if (!id) return;
  const approved = approveReadOnly && readOnlyCommand(data);
  console.error(`[genui:discovery] 审批请求 ${id} → ${approved ? '批准' : '拒绝'}`);
  const token = typeof data.approvalToken === 'string' ? data.approvalToken : undefined;
  const respond = async (approvalToken?: string) => {
    if (!approvalToken) return api(`/api/approvals/${id}`, { method: 'POST', body: JSON.stringify({ approved }) });
    return api(`/api/approvals/${id}`, { method: 'POST', body: JSON.stringify({ approved, approvalToken }) });
  };
  try {
    await respond(token);
  } catch (error) {
    // SSE 里的 token 可能因列表快照过期/缺失而失效；回查一次挂起清单再回答。
    console.error(`[genui:discovery] 审批 ${id} 首次回答失败，回查清单：${error instanceof Error ? error.message : String(error)}`);
    const listed = await api<{ pending: { id: string; approvalToken?: string }[] }>('/api/approvals');
    const pending = listed.pending.find((item) => item.id === id);
    if (!pending) {
      console.error(`[genui:discovery] 审批 ${id} 已不在挂起清单`);
      return;
    }
    await respond(pending.approvalToken);
  }
}

interface RunObservation {
  discovered: boolean;
  view?: unknown;
  recipe?: string;
  error?: string;
  tools: string[];
}

function parseFrame(block: string): { event?: string; data: Record<string, unknown> } | undefined {
  const lines = block.split('\n');
  const event = lines
    .find((line) => line.startsWith('event:'))
    ?.slice(6)
    .trim();
  const json = lines
    .filter((line) => line.startsWith('data:'))
    .map((line) => line.slice(5).trim())
    .join('\n');
  if (!json) return;
  try {
    return { event, data: JSON.parse(json) as Record<string, unknown> };
  } catch {
    return;
  }
}

async function collectFrame(block: string, result: RunObservation): Promise<boolean> {
  const frame = parseFrame(block);
  if (!frame) return false;
  const { event, data } = frame;
  if (event === 'approval_required') await answerApproval(data);
  if (event === 'tool_start') collectToolStart(data, result);
  if (event === 'tool_result') collectToolResult(data, result);
  if (event === 'error') result.error = String(data.error ?? '模型返回错误');
  return event === 'done' || event === 'error';
}

function collectToolStart(data: Record<string, unknown>, result: RunObservation): void {
  const name = String(data.name ?? '');
  if (name) result.tools.push(name);
  if (name && traceTools) console.error(`[trace] tool_start ${name}`);
  if (name !== 'present_view') return;
  result.discovered = true;
  result.recipe = parseToolRecipe(data.args) ?? result.recipe;
}

function collectToolResult(data: Record<string, unknown>, result: RunObservation): void {
  if (data.ok === true && data.view && !validateViewPayload(data.view).length) result.view = data.view;
}

async function observeRun(runId: string): Promise<RunObservation> {
  const result: RunObservation = { discovered: false, tools: [] };
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(`${baseUrl}/api/v2/runs/${runId}/events`, {
      headers: { ...headers, Accept: 'text/event-stream', 'Last-Event-ID': '0' },
      signal: controller.signal,
    });
    if (!response.ok || !response.body) throw new Error(`事件订阅失败（${response.status}）`);
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer = (buffer + decoder.decode(value, { stream: true })).replace(/\r\n/g, '\n');
        for (let boundary = buffer.indexOf('\n\n'); boundary >= 0; boundary = buffer.indexOf('\n\n')) {
          const block = buffer.slice(0, boundary);
          buffer = buffer.slice(boundary + 2);
          if (await collectFrame(block, result)) return result;
        }
      }
    } finally {
      await reader.cancel().catch(() => undefined);
      reader.releaseLock();
    }
  } catch (error) {
    result.error = error instanceof Error ? error.message : String(error);
  } finally {
    clearTimeout(timer);
  }
  return result;
}

async function inspectReplay(sessionId: string, runId: string, observed: RunObservation): Promise<boolean> {
  if (!observed.view) return false;
  const messages = await api<{ traceId?: string; view?: unknown }[]>(`/api/sessions/${sessionId}/messages`);
  return messages.some((message) => message.traceId === runId && JSON.stringify(message.view) === JSON.stringify(observed.view));
}

async function runCase(item: GenUiDiscoveryCase): Promise<CaseResult> {
  const startedAt = Date.now();
  let sessionId = '';
  let discovered = false;
  let replayable = false;
  let recipe: string | undefined;
  let status = 'unknown';
  let error: string | undefined;
  let answerChars = 0;
  const tools: string[] = [];
  try {
    const session = await api<{ id: string }>('/api/sessions', {
      method: 'POST',
      body: JSON.stringify({ model, provider }),
    });
    sessionId = session.id;
    const message = item.context
      ? `背景资料（可直接使用；不要为了补资料去检索仓库或写文件）：\n${item.context}\n\n任务：${item.prompt}`
      : item.prompt;
    const created = await api<{ runId: string }>(`/api/v2/sessions/${sessionId}/runs`, {
      method: 'POST',
      headers: { 'Idempotency-Key': crypto.randomUUID() },
      body: JSON.stringify({
        message,
        model: model || undefined,
        provider: provider || undefined,
        authorization: { readOnly: true },
        ...(toolNames?.length ? { toolNames } : {}),
      }),
    });
    const observed = await observeRun(created.runId);
    ({ discovered, recipe, error } = observed);
    tools.push(...observed.tools);
    const run = await api<RunInfo>(`/api/v2/runs/${created.runId}`);
    status = run.status;
    answerChars = (run.answer ?? '').length;
    if (run.error) error = run.error;
    replayable = await inspectReplay(sessionId, run.id, observed);
  } catch (caught) {
    status = 'error';
    error = caught instanceof Error ? caught.message : String(caught);
  } finally {
    if (sessionId) await api(`/api/sessions/${sessionId}`, { method: 'DELETE' }).catch(() => undefined);
  }
  return {
    id: item.id,
    category: item.category,
    expectedRecipe: item.expectedRecipe,
    discovered,
    replayable,
    recipe,
    status,
    completed: status === 'completed',
    durationMs: Date.now() - startedAt,
    error,
    answerChars,
    ...(tools.length ? { tools } : {}),
  };
}

const results: CaseResult[] = [];
for (const item of selected) {
  process.stdout.write(`[genui:discovery] ${item.id} ... `);
  const result = await runCase(item);
  results.push(result);
  console.log(
    `${result.discovered ? '调用版式工具' : '未调用版式工具'} · ${result.replayable ? '视图可回放' : '未验证到可回放视图'} · ${result.status} · ${result.durationMs}ms`,
  );
}

const hit = results.filter((item) => item.discovered).length;
const completed = results.filter((item) => item.completed).length;
const replayable = results.filter((item) => item.replayable).length;
const replayableCompleted = results.filter((item) => item.replayable && item.completed).length;
const rate = results.length ? hit / results.length : 0;
const strictRate = results.length ? replayableCompleted / results.length : 0;
const report = {
  generatedAt: new Date().toISOString(),
  ...(label ? { label } : {}),
  baseUrl,
  model: model || '(session default)',
  provider: provider || '(session default)',
  total: results.length,
  completed,
  discovered: hit,
  replayable,
  replayableCompleted,
  discoveryRate: Number(rate.toFixed(4)),
  strictDiscoveryRate: Number(strictRate.toFixed(4)),
  threshold: 0.4,
  passedThreshold: strictRate >= 0.4,
  cases: results,
};
const reportDir = join(rootDir, 'evals', 'reports', 'genui-discovery');
mkdirSync(reportDir, { recursive: true });
const reportPath = option('--report') ?? join(reportDir, `${new Date().toISOString().replace(/[:.]/g, '-')}.json`);
writeFileSync(reportPath, JSON.stringify(report, null, 2), 'utf8');
console.log(
  `\n[genui:discovery] 调用 ${hit}/${results.length} · 可回放 ${replayable}/${results.length} · 可回放且完成 ${replayableCompleted}/${results.length} · ${strictRate >= 0.4 ? 'PASS' : 'BELOW'} · ${reportPath}`,
);
process.exit(strictRate >= 0.4 ? 0 : 1);
