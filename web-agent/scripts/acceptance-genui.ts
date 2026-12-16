/** 生成式 UI 真实链路验收：空视图修复、表单自动提交动作、sources 双 id、read_file 别名。 */
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';

type JsonFn = <T = unknown>(path: string, init?: RequestInit) => Promise<T>;
type ChatFn = (
  prompt: string,
  options?: Record<string, unknown>,
) => Promise<{ sessionId: string; run: { id: string; status: string }; answer: string }>;

interface GenuiDeps {
  workspace: string;
  json: JsonFn;
  chat: ChatFn;
  guarded: (id: string, action: () => Promise<void>) => Promise<void>;
  record: (id: string, ok: boolean, detail: string) => void;
}

interface ToolCallView {
  id?: string;
  name?: string;
  status?: string;
  argsSummary?: string;
  failure?: { code?: string };
}

interface ViewLike {
  actions?: { id?: string; kind?: string; text?: string }[];
  spec?: { elements?: Record<string, { type?: string; props?: Record<string, unknown> }> };
  state?: Record<string, unknown>;
}

async function callsOf(deps: GenuiDeps, runId: string): Promise<ToolCallView[]> {
  return deps.json<ToolCallView[]>(`/api/v2/runs/${runId}/tools`);
}

async function resultContent(deps: GenuiDeps, runId: string, callId: string): Promise<string> {
  const page = await deps.json<{ content?: string }>(`/api/v2/runs/${runId}/results/${callId}?limit=16000`);
  return String(page.content ?? '');
}

function callDetail(calls: ToolCallView[]): string {
  return calls.map((call) => `${String(call.name ?? '')}:${String(call.status ?? '')}`).join('|');
}

function failedCalls(calls: ToolCallView[]): string[] {
  return calls.filter((call) => call.status === 'failed').map((call) => `${String(call.name)}:${String(call.failure?.code ?? '')}`);
}

/** 模型可能先调 catalog 再 render：view 随最终 assistant 消息返回，render 调用于成功调用中取最后一次。 */
async function renderedView(
  deps: GenuiDeps,
  runId: string,
  sessionId: string,
  calls: ToolCallView[],
): Promise<{ call?: ToolCallView; view: ViewLike; content: string } | undefined> {
  const messages = await deps.json<{ role?: string; view?: ViewLike }[]>(`/api/sessions/${sessionId}/messages`);
  const message = [...messages].reverse().find((item) => item.role === 'assistant' && item.view);
  if (!message?.view) return undefined;
  const renderCall = calls
    .filter((call) => call.name === 'present_view' && call.status === 'succeeded')
    .reverse()
    .find((call) => !/"action"\s*:\s*"catalog"/.test(call.argsSummary ?? ''));
  const content = renderCall?.id ? await resultContent(deps, runId, renderCall.id) : '';
  return { call: renderCall, view: message.view, content };
}

async function dashboardCase(deps: GenuiDeps): Promise<void> {
  const result = await deps.chat(
    '给我展示一下你的生成式UI：用 present_view 做一个 dashboard（工作区总览），至少 3 个指标、1 条进度和 1 条待办，数据用字面量即可。不要调用其他工具，完成后用一句话介绍。',
    { agentMode: 'standard' },
  );
  const calls = await callsOf(deps, result.run.id);
  const rendered = await renderedView(deps, result.run.id, result.sessionId, calls);
  const keyValues = Object.values(rendered?.view.spec?.elements ?? {}).filter((element) => element.type === 'KeyValue');
  const metrics = keyValues.flatMap((element) => (Array.isArray(element.props?.items) ? element.props.items : []));
  const manage = calls.some((call) => call.name === 'manage_tools');
  deps.record(
    'genui-dashboard-empty',
    result.run.status === 'completed' && Boolean(rendered) && failedCalls(calls).length === 0 && metrics.length >= 1 && !manage,
    `status=${result.run.status} calls=${callDetail(calls)} metrics=${metrics.length} manage_tools=${manage} answer=${result.answer.slice(-60)}`,
  );
}

async function formCase(deps: GenuiDeps): Promise<void> {
  const result = await deps.chat(
    '请用 present_view 的 form 版式渲染一个澄清表单：收集「目标语言」（选项：中文、英文）和「严格模式」（选项：是、否）两个字段。只传 recipe="form" 和 data（title/fields/actionId），不要传 actions，让服务端自动补提交动作。不要调用其他工具。',
    { agentMode: 'standard' },
  );
  const calls = await callsOf(deps, result.run.id);
  const rendered = await renderedView(deps, result.run.id, result.sessionId, calls);
  const form = Object.values(rendered?.view.spec?.elements ?? {}).find((element) => element.type === 'Form');
  const actionId = typeof form?.props?.action === 'string' ? form.props.action : '';
  const action = rendered?.view.actions?.find((item) => item.id === actionId && item.kind === 'prompt');
  const auto = Boolean(rendered?.call?.argsSummary && !/"actions"\s*:/.test(rendered.call.argsSummary));
  deps.record(
    'genui-form-auto',
    result.run.status === 'completed' && Boolean(rendered) && Boolean(form) && Boolean(action) && auto && failedCalls(calls).length === 0,
    `status=${result.run.status} calls=${callDetail(calls)} action=${actionId || 'none'} auto=${auto} answer=${result.answer.slice(-60)}`,
  );
}

async function sourcesCase(deps: GenuiDeps): Promise<void> {
  const result = await deps.chat(
    '先用 list_dir 列出当前目录（path 为 "."），再用 present_view 的 recipe="sources" 展示目录条目：sources 里用 {"files":{"name":"list_dir"}}（或直接引用刚才 list_dir 的真实 tool_call_id），data 为 {"title":"目录条目","items":{"$state":"/files/entries"}}。最后用一句话总结。',
    { agentMode: 'standard' },
  );
  const calls = await callsOf(deps, result.run.id);
  const rendered = await renderedView(deps, result.run.id, result.sessionId, calls);
  const content = rendered?.content ?? '';
  const failedPresent = calls.filter((call) => call.name === 'present_view' && call.status === 'failed');
  let sourceErrors = 0;
  for (const call of failedPresent) {
    if (call.id && (await resultContent(deps, result.run.id, call.id)).includes('找不到工具结果')) sourceErrors++;
  }
  const stateValues = Object.values(rendered?.view.state ?? {});
  const entries = stateValues.flatMap((value) =>
    value && typeof value === 'object' && Array.isArray((value as { entries?: unknown[] }).entries)
      ? ((value as { entries: unknown[] }).entries ?? [])
      : [],
  );
  deps.record(
    'genui-sources-id',
    result.run.status === 'completed' &&
      calls.some((call) => call.name === 'list_dir' && call.status === 'succeeded') &&
      Boolean(rendered) &&
      entries.length > 0 &&
      !content.includes('找不到工具结果') &&
      sourceErrors === 0,
    `status=${result.run.status} calls=${callDetail(calls)} entries=${entries.length} presentFailures=${failedPresent.length} sourceErrors=${sourceErrors} answer=${result.answer.slice(-60)}`,
  );
}

async function readAliasCase(deps: GenuiDeps): Promise<void> {
  writeFileSync(join(deps.workspace, 'package.json'), '{"name":"mh-acceptance-demo"}\n', 'utf8');
  const result = await deps.chat(
    '请调用 read_file 读取 package.json：调用参数必须使用键名 target_file（值为 "package.json"），不要用 path 键。读到内容后用一句话说明项目名，并回复 READ-ALIAS-OK。',
    { agentMode: 'standard' },
  );
  const calls = await callsOf(deps, result.run.id);
  const read = calls.find((call) => call.name === 'read_file' && call.status === 'succeeded');
  deps.record(
    'read-file-alias',
    result.run.status === 'completed' && Boolean(read) && result.answer.includes('READ-ALIAS-OK'),
    `status=${result.run.status} calls=${callDetail(calls)} answer=${result.answer.slice(-80)}`,
  );
}

/** 依次跑 4 个生成式 UI / 参数易用性真实用例。 */
export async function runGenuiAcceptance(deps: GenuiDeps): Promise<void> {
  await deps.guarded('genui-dashboard-empty', () => dashboardCase(deps));
  await deps.guarded('genui-form-auto', () => formCase(deps));
  await deps.guarded('genui-sources-id', () => sourcesCase(deps));
  await deps.guarded('read-file-alias', () => readAliasCase(deps));
}
