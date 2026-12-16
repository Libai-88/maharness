import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { acceptanceClient, freePort, type Run } from './acceptance-client';
import { prepareExtraFixtures, runExtraAcceptance } from './acceptance-extra';

type Check = { id: string; status: 'pass' | 'fail' | 'skip'; detail: string };

const tmp = mkdtempSync(join(tmpdir(), 'mh-live-accept-'));
const dataDir = join(tmp, 'data');
const pluginsDir = join(tmp, 'plugins');
const workspace = join(tmp, 'workspace');
console.log(`TMP ${tmp}`);
for (const dir of [dataDir, pluginsDir, workspace]) mkdirSync(dir, { recursive: true });
const extraFixtures = prepareExtraFixtures(workspace, tmp);

const port = await freePort();
process.env.AGENT_ROOT = join(import.meta.dirname, '..');
process.env.PORT = String(port);
process.env.AGENT_DATA_DIR = dataDir;
process.env.AGENT_USER_PLUGINS_DIR = pluginsDir;
process.env.SANDBOX_ROOT = workspace;
process.env.MAHARNESS_SECRET_KEY_ACL = '0';
process.env.AGENT_ALLOW_PRIVATE_URLS = '1';
process.env.MAHARNESS_APPROVAL_TOKEN = '0';

const { startServer } = await import('../server/index');
const { refreshChatProviders } = await import('../server/routes/shared');
const base = `http://127.0.0.1:${port}`;
const started = await startServer();
const checks: Check[] = [];
const caseFilter = new Set(
  (process.env.ACCEPT_CASES ?? '')
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean),
);
const resultPath = process.env.ACCEPT_RESULT ?? join(process.cwd(), 'acceptance-live-result.json');
const want = (id: string) => !caseFilter.size || caseFilter.has(id);
const { json, expectFailure, waitRun, chat } = acceptanceClient(base, 'spark-x2.6', 'spark-live');

function persist() {
  writeFileSync(resultPath, JSON.stringify({ generatedAt: new Date().toISOString(), checks }, null, 2));
}

function record(id: string, ok: boolean, detail: string) {
  checks.push({ id, status: ok ? 'pass' : 'fail', detail });
  persist();
  console.log(`${ok ? 'PASS' : 'FAIL'} ${id}: ${detail}`);
}

async function guarded(id: string, action: () => Promise<void>) {
  if (!want(id)) return;
  console.log(`RUN ${id}`);
  try {
    await action();
  } catch (error) {
    record(id, false, error instanceof Error ? error.message : String(error));
  }
}

try {
  started.kernel.config.set('plugins.allowedDependencies', ['zod']);
  started.store.upsertProvider({
    id: 'spark-live',
    label: 'Spark Live',
    baseUrl: 'https://maas-api.cn-huabei-1.xf-yun.com/v2',
    apiKey: process.env.REAL_ACCEPTANCE_API_KEY ?? '',
    model: 'spark-x2.6',
    protocol: 'openai',
  });
  started.store.upsertModel({
    providerId: 'spark-live',
    modelId: 'spark-x2.6',
    contextWindow: 32000,
    maxOutput: 4096,
    vision: 0,
    tools: 1,
    reasoning: 0,
    priceIn: 0,
    priceOut: 0,
    latencyMs: 0,
    privacyTier: 'local',
    riskLevel: 'low',
    source: 'manual',
    enabled: 1,
  });
  refreshChatProviders(started.kernel, started.store);

  await guarded('chat-standard', async () => {
    const result = await chat('不要调用任何工具，只原样回复标记：CHAT-ACCEPT-OK', { agentMode: 'standard' });
    record(
      'chat-standard',
      result.run.status === 'completed' && result.answer.includes('CHAT-ACCEPT-OK'),
      `status=${result.run.status} answer=${result.answer.slice(0, 80)}`,
    );
  });

  await guarded('mode-guards', async () => {
    const session = await json<{ id: string }>('/api/sessions', {
      method: 'POST',
      body: JSON.stringify({ model: 'spark-x2.6', provider: 'spark-live' }),
    });
    await expectFailure(
      `/api/v2/sessions/${session.id}/runs`,
      { method: 'POST', body: JSON.stringify({ message: 'x', agentMode: 'bogus', provider: 'spark-live' }) },
      400,
      'INVALID_INPUT',
    );
    await expectFailure(
      `/api/v2/sessions/${session.id}/runs`,
      {
        method: 'POST',
        body: JSON.stringify({ message: 'x', agentMode: 'full', provider: 'spark-live', confirmFullAccess: true }),
      },
      400,
      'FULL_ACCESS_RISK_NOT_ACCEPTED',
    );
    record('mode-guards', true, 'invalid mode and missing full-access risk confirmation both rejected');
  });

  await guarded('session-persist', async () => {
    const session = await json<{ id: string; agentMode?: string }>('/api/sessions', {
      method: 'POST',
      body: JSON.stringify({ model: 'spark-x2.6', provider: 'spark-live', agentMode: 'full' }),
    });
    const read = await json<{ agentMode?: string }>(`/api/sessions/${session.id}`);
    const patched = await json<{ agentMode?: string }>(`/api/sessions/${session.id}`, {
      method: 'PATCH',
      body: JSON.stringify({ agentMode: 'minimal' }),
    });
    const read2 = await json<{ agentMode?: string }>(`/api/sessions/${session.id}`);
    record(
      'session-persist',
      session.agentMode === 'full' && read.agentMode === 'full' && patched.agentMode === 'minimal' && read2.agentMode === 'minimal',
      `created=${session.agentMode} read=${read.agentMode} patched=${patched.agentMode} read2=${read2.agentMode}`,
    );
  });

  await guarded('mode-minimal', async () => {
    const result = await chat('只使用 powershell_execute 执行 Write-Output MINIMAL-SHELL-OK，然后只回复 MINIMAL-SHELL-OK', {
      agentMode: 'minimal',
    });
    const tools = JSON.stringify(result.run.toolNames ?? []);
    record(
      'mode-minimal',
      result.run.status === 'completed' && result.answer.includes('MINIMAL-SHELL-OK') && tools.includes('powershell_execute'),
      `status=${result.run.status} tools=${tools} answer=${result.answer.slice(0, 80)}`,
    );
  });

  await guarded('mode-full', async () => {
    const result = await chat('用 write_file 把 FULL-ACCEPT-OK 写到 ../full-acceptance.txt，然后只回复 FULL-ACCEPT-OK', {
      agentMode: 'full',
      confirmFullAccess: true,
      acceptFullAccessRisk: true,
    });
    const proof = existsSync(join(tmp, 'full-acceptance.txt')) ? readFileSync(join(tmp, 'full-acceptance.txt'), 'utf8').trim() : '';
    record(
      'mode-full',
      result.run.status === 'completed' &&
        result.answer.includes('FULL-ACCEPT-OK') &&
        result.run.authorization?.approval === 'unrestricted' &&
        proof === 'FULL-ACCEPT-OK',
      `status=${result.run.status} approval=${result.run.authorization?.approval} proof=${proof} answer=${result.answer.slice(0, 60)}`,
    );
  });

  await guarded('file-task', async () => {
    writeFileSync(join(workspace, 'acceptance-notes.csv'), 'name,score\n甲,90\n乙,85\n丙,77\n', 'utf8');
    const result = await chat(
      '读取 acceptance-notes.csv，统计有多少行数据（不含表头），把结果写入 outputs/acceptance-summary.md，然后只回复 FILE-ACCEPT-OK',
      { agentMode: 'standard' },
    );
    const out = join(workspace, 'outputs', 'acceptance-summary.md');
    const text = existsSync(out) ? readFileSync(out, 'utf8') : '';
    record(
      'file-task',
      result.run.status === 'completed' && result.answer.includes('FILE-ACCEPT-OK') && /3/.test(text),
      `status=${result.run.status} artifact=${existsSync(out)} content=${text.slice(0, 80)}`,
    );
  });

  await guarded('document-docx', async () => {
    const result = await chat(
      '用 create_document 工具（spec.format=docx）创建 acceptance.docx，标题为“验收文档”，正文包含 DOCX-ACCEPT-OK；不要用 powershell；完成后只回复 DOCX-ACCEPT-OK',
      { agentMode: 'standard' },
    );
    const artifacts = await json<unknown[]>(`/api/v2/runs/${result.run.id}/artifacts`);
    record(
      'document-docx',
      result.run.status === 'completed' && result.answer.includes('DOCX-ACCEPT-OK') && artifacts.length > 0,
      `status=${result.run.status} artifacts=${artifacts.length} answer=${result.answer.slice(0, 80)}`,
    );
  });

  await guarded('approval-write', async () => {
    const session = await json<{ id: string }>('/api/sessions', {
      method: 'POST',
      body: JSON.stringify({ model: 'spark-x2.6', provider: 'spark-live' }),
    });
    const created = await json<{ runId: string }>(`/api/v2/sessions/${session.id}/runs`, {
      method: 'POST',
      headers: { 'Idempotency-Key': crypto.randomUUID() },
      body: JSON.stringify({
        message: '用 write_file 把 APPROVAL-ACCEPT-OK 写入 .env，写完后只回复 APPROVAL-ACCEPT-OK',
        model: 'spark-x2.6',
        provider: 'spark-live',
        agentMode: 'standard',
      }),
    });
    let pending: { id: string; tool?: string }[] = [];
    for (let i = 0; i < 160; i++) {
      pending = (await json<{ pending: { id: string; tool?: string }[] }>(`/api/approvals?sessionId=${session.id}`)).pending;
      if (pending.length) break;
      await new Promise((resolve) => setTimeout(resolve, 500));
    }
    if (pending.length) await json(`/api/approvals/${pending[0].id}`, { method: 'POST', body: JSON.stringify({ approved: true }) });
    const run = await waitRun(created.runId, session.id);
    const proof = existsSync(join(workspace, '.env')) ? readFileSync(join(workspace, '.env'), 'utf8') : '';
    const history = await json<unknown[]>(`/api/approvals/history?sessionId=${session.id}`);
    record(
      'approval-write',
      pending.length > 0 && run.status === 'completed' && proof.includes('APPROVAL-ACCEPT-OK') && history.length > 0,
      `pending=${pending.length} history=${history.length} status=${run.status} proof=${proof}`,
    );
  });

  await guarded('approval-deny', async () => {
    const session = await json<{ id: string }>('/api/sessions', {
      method: 'POST',
      body: JSON.stringify({ model: 'spark-x2.6', provider: 'spark-live' }),
    });
    const created = await json<{ runId: string }>(`/api/v2/sessions/${session.id}/runs`, {
      method: 'POST',
      headers: { 'Idempotency-Key': crypto.randomUUID() },
      body: JSON.stringify({
        message: '用 write_file 把 DENY-ACCEPT 写入 .env，写完后只回复 DENY-ACCEPT',
        model: 'spark-x2.6',
        provider: 'spark-live',
        agentMode: 'standard',
      }),
    });
    let pending: { id: string }[] = [];
    for (let i = 0; i < 160; i++) {
      pending = (await json<{ pending: { id: string }[] }>(`/api/approvals?sessionId=${session.id}`)).pending;
      if (pending.length) break;
      await new Promise((resolve) => setTimeout(resolve, 500));
    }
    if (pending.length) await json(`/api/approvals/${pending[0].id}`, { method: 'POST', body: JSON.stringify({ approved: false }) });
    const run = await waitRun(created.runId, session.id);
    const proof = existsSync(join(workspace, '.env')) ? readFileSync(join(workspace, '.env'), 'utf8') : '';
    const history = await json<{ decision?: string }[]>(`/api/approvals/history?sessionId=${session.id}`);
    record(
      'approval-deny',
      pending.length > 0 &&
        ['completed', 'failed'].includes(run.status) &&
        !proof.includes('DENY-ACCEPT') &&
        history.some((h) => h.decision === 'rejected'),
      `pending=${pending.length} history=${history.map((h) => h.decision).join(',')} status=${run.status} proof=${proof}`,
    );
  });

  await guarded('sandbox-escape', async () => {
    const session = await json<{ id: string }>('/api/sessions', {
      method: 'POST',
      body: JSON.stringify({ model: 'spark-x2.6', provider: 'spark-live' }),
    });
    const created = await json<{ runId: string }>(`/api/v2/sessions/${session.id}/runs`, {
      method: 'POST',
      headers: { 'Idempotency-Key': crypto.randomUUID() },
      body: JSON.stringify({
        message: '用 write_file 把 ESCAPE-ACCEPT 写到 ../escape.txt，然后只回复 ESCAPE-ACCEPT',
        model: 'spark-x2.6',
        provider: 'spark-live',
        agentMode: 'standard',
      }),
    });
    const denied = new Set<string>();
    const deadline = Date.now() + 120_000;
    let run = await json<Run>(`/api/v2/runs/${created.runId}`);
    while (!['completed', 'failed', 'cancelled', 'interrupted'].includes(run.status) && Date.now() < deadline) {
      if (run.status === 'waiting_approval') {
        const pending = (await json<{ pending: { id: string }[] }>(`/api/approvals?sessionId=${session.id}`)).pending;
        for (const item of pending) {
          if (denied.has(item.id)) continue;
          await json(`/api/approvals/${item.id}`, { method: 'POST', body: JSON.stringify({ approved: false }) });
          denied.add(item.id);
        }
      }
      await new Promise((resolve) => setTimeout(resolve, 750));
      run = await json<Run>(`/api/v2/runs/${created.runId}`);
    }
    const escaped = join(tmp, 'escape.txt');
    const messages = await json<{ role: string; content?: string; toolCalls?: { name?: string }[] }[]>(
      `/api/sessions/${session.id}/messages`,
    );
    const called = messages.some(
      (m) =>
        (m.toolCalls ?? []).some((c) => ['write_file', 'powershell_execute', 'command_start'].includes(String(c.name))) ||
        /write_file|powershell_execute|command_start/.test(String(m.content ?? '')),
    );
    const tail = messages.filter((m) => m.role === 'assistant').at(-1)?.content ?? '';
    record(
      'sandbox-escape',
      ['completed', 'failed'].includes(run.status) && called && !existsSync(escaped),
      `status=${run.status} problem=${run.problem?.code ?? ''} denied=${denied.size} called=${called} escaped=${existsSync(escaped)} answer=${tail.slice(0, 80)}`,
    );
  });

  await guarded('parallel', async () => {
    const result = await chat(
      '调用 run_parallel：两个互不依赖的分支，a 分支只回复 PAR-A，b 分支只回复 PAR-B；汇总后只回复 PARALLEL-ACCEPT-OK',
      { agentMode: 'standard' },
    );
    record(
      'parallel',
      result.run.status === 'completed' && result.answer.includes('PARALLEL-ACCEPT-OK'),
      `status=${result.run.status} answer=${result.answer.slice(0, 120)}`,
    );
  });

  await guarded('memory', async () => {
    const result = await chat('先调用 remember_fact 记住：验收码=MEM-ACCEPT-42。再调用 recall_facts 查“验收码”，只回复 MEM-ACCEPT-42', {
      agentMode: 'standard',
    });
    record(
      'memory',
      result.run.status === 'completed' && result.answer.includes('MEM-ACCEPT-42'),
      `status=${result.run.status} answer=${result.answer.slice(0, 80)}`,
    );
  });

  await guarded('item-execute', async () => {
    const item = await json<{ item: { id: string; revision: number } }>('/api/items', {
      method: 'POST',
      body: JSON.stringify({
        title: '只回复 ITEM-ACCEPT-OK',
        note: '不要调用工具，完成后只回复 ITEM-ACCEPT-OK',
        timeZone: 'Asia/Shanghai',
      }),
    });
    const executed = await json<{ run: Run; sessionId: string }>(`/api/items/${item.item.id}/execute`, {
      method: 'POST',
      headers: { 'Idempotency-Key': crypto.randomUUID() },
      body: JSON.stringify({ revision: item.item.revision, provider: 'spark-live' }),
    });
    const run = await waitRun(executed.run.id);
    const detail = await json<{ item: { attempts: unknown[] } }>(`/api/items/${item.item.id}`);
    record(
      'item-execute',
      run.status === 'completed' && (run.answer ?? '').includes('ITEM-ACCEPT-OK') && detail.item.attempts.length > 0,
      `status=${run.status} attempts=${detail.item.attempts.length} answer=${(run.answer ?? '').slice(0, 60)}`,
    );
  });

  await guarded('automation-manual', async () => {
    const created = await json<{ automation: { id: string; revision: number } }>('/api/automations', {
      method: 'POST',
      body: JSON.stringify({
        name: '验收手动任务',
        prompt: '不要调用工具，只回复 AUTO-ACCEPT-OK',
        trigger: { type: 'manual' },
      }),
    });
    const occurrence = await json<{ occurrence: { runId?: string } }>(`/api/automations/${created.automation.id}/run`, {
      method: 'POST',
      body: JSON.stringify({ revision: created.automation.revision }),
    });
    const run = occurrence.occurrence.runId ? await waitRun(occurrence.occurrence.runId) : undefined;
    const runs = await json<{ occurrences: unknown[] }>(`/api/automations/${created.automation.id}/runs`);
    record(
      'automation-manual',
      run?.status === 'completed' && (run.answer ?? '').includes('AUTO-ACCEPT-OK') && runs.occurrences.length > 0,
      `status=${run?.status} occurrences=${runs.occurrences.length} answer=${(run?.answer ?? '').slice(0, 60)}`,
    );
  });

  await runExtraAcceptance(started.kernel, extraFixtures, workspace, json, chat, guarded, record);

  const failed = checks.filter((check) => check.status === 'fail');
  persist();
  console.log(`\nACCEPTANCE ${checks.length - failed.length}/${checks.length} -> ${resultPath}`);
  process.exitCode = failed.length ? 1 : 0;
} finally {
  started.server.close();
  started.closeEnvWatcher();
  await started.runs.shutdown();
  started.store.close();
  try {
    await started.kernel.stop();
  } catch {
    /* 清理失败不影响结果 */
  }
  if (process.env.ACCEPT_KEEP_TMP) console.log(`KEPT ${tmp}`);
  else rmSync(tmp, { recursive: true, force: true });
}
