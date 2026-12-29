import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Store } from '../db';
import { RunService } from '../run-service';

const RUN_TERMINAL_SET = new Set(['completed', 'failed', 'cancelled', 'interrupted']);

function makeService(runner: unknown) {
  const store = new Store(':memory:');
  const session = store.createSession('test', 'test');
  const environment = {
    store,
    runner: () => runner,
    workspace: () => process.cwd(),
    provider: () => ({ id: 'test', model: 'test' }),
    prepare: () => ({ provider: { id: 'test' }, model: 'test', messages: [], traceId: '' }),
  };
  const service = new RunService(environment as never);
  return { store, session, service };
}

function readAllEvents(store: Store, runId: string) {
  const out: Array<{ seq: number; type: string; data: Record<string, unknown> }> = [];
  let after = 0;
  for (;;) {
    const page = store.runs.events(runId, after, 500);
    if (!page.length) break;
    out.push(...page);
    after = page[page.length - 1]!.seq;
    if (page.length < 500) break;
  }
  return out;
}

function deltaTextOf(events: Array<{ type: string; data: Record<string, unknown> }>): string {
  return events
    .filter((e) => e.type === 'delta')
    .map((e) => String(e.data.text ?? ''))
    .join('');
}

test('2,000 个 token 碎片合批落库：正文与 seq 连续无损，runs_v2 不被逐 token 重写或反复整行解析', async () => {
  const count = 2000;
  const expected = Array.from({ length: count }, (_, i) => `片${i}·`).join('');
  const runner = {
    approveApproval: () => false,
    async *run() {
      for (let i = 0; i < count; i++) yield { type: 'delta', text: `片${i}·` };
      yield { type: 'assistant_done', content: expected, reasoning: '', usage: { input: 10, output: count }, cost: 0 };
    },
  };
  const { store, session, service } = makeService(runner);
  const repoDb = (store.runs as unknown as { db: { prepare: (sql: string) => Record<string, unknown> } }).db;
  const origPrepare = repoDb.prepare.bind(repoDb);
  let runsUpdates = 0;
  let runsSelects = 0;
  repoDb.prepare = (sql: string) => {
    const stmt = origPrepare(sql);
    const norm = sql.replace(/\s+/g, ' ').trim();
    const isUpdate = norm.startsWith('UPDATE runs_v2');
    const isSelect = norm.startsWith('SELECT') && norm.includes('FROM runs_v2');
    if (!isUpdate && !isSelect) return stmt;
    for (const m of ['get', 'all', 'run']) {
      const fn = stmt[m] as (...args: unknown[]) => unknown;
      stmt[m] = (...args: unknown[]) => {
        if (isUpdate) runsUpdates++;
        else runsSelects++;
        return fn.apply(stmt, args);
      };
    }
    return stmt;
  };

  try {
    const run = service.create(session, { message: 'burst', harnessProfile: 'freehand' });
    // 在 create 返回后同步清零统计，只计执行期增量
    runsUpdates = 0;
    runsSelects = 0;
    await new Promise<void>((resolve) => {
      const off = service.subscribe(run.id, (ev) => {
        if (ev.type === 'state' && RUN_TERMINAL_SET.has(String(ev.data.status))) {
          off();
          resolve();
        }
      });
    });
    const finalRun = service.get(run.id, 'default');
    assert.equal(finalRun.status, 'completed', finalRun.error);
    assert.equal(finalRun.answer, expected);

    const all = readAllEvents(store, run.id);
    assert.deepEqual(
      all.map((e) => e.seq),
      all.map((_, i) => i + 1),
      '事件 seq 必须严格 1..N 连续',
    );
    assert.equal(deltaTextOf(all), expected, '持久化日志重放正文必须逐字节一致');

    const deltaRows = all.filter((e) => e.type === 'delta').length;
    assert.ok(deltaRows <= 100, `2,000 碎片落库行数应 ≤100（至少 20× 收敛），实测 ${deltaRows}`);
    assert.ok(runsUpdates <= 30, `纯文本流式期间 runs_v2 UPDATE 应 ≤30 次（不得逐 token 重写），实测 ${runsUpdates}`);
    assert.ok(runsSelects <= 120, `纯文本流式期间 runs_v2 SELECT 应 ≤120 次，实测 ${runsSelects}`);
  } finally {
    await service.shutdown();
    store.close();
  }
});

test('慢速 token 流：首字即时下发、运行中途持续可见，不攒到结束一次性吐出，且落库合并', async () => {
  const expected = Array.from({ length: 30 }, (_, i) => `w${i} `).join('');
  const runner = {
    approveApproval: () => false,
    async *run() {
      for (let i = 0; i < 30; i++) {
        yield { type: 'delta', text: `w${i} ` };
        await new Promise((r) => setTimeout(r, 10));
      }
      yield { type: 'assistant_done', content: expected, reasoning: '', usage: { input: 10, output: 30 }, cost: 0 };
    },
  };
  const { store, session, service } = makeService(runner);
  try {
    const t0 = Date.now();
    const received: Array<{ t: number; text: string }> = [];
    let finishedAt = 0;
    const run = service.create(session, { message: 'slow', harnessProfile: 'freehand' });
    const completed = new Promise<void>((resolve) => {
      const off = service.subscribe(run.id, (ev) => {
        if (ev.type === 'delta') received.push({ t: Date.now() - t0, text: String(ev.data.text ?? '') });
        if (ev.type === 'state' && RUN_TERMINAL_SET.has(String(ev.data.status))) {
          finishedAt = Date.now() - t0;
          off();
          resolve();
        }
      });
    });
    await completed;
    assert.ok(received.length > 0, '应实时收到 delta 发布');
    assert.equal(received.map((r) => r.text).join(''), expected);
    assert.ok(received[0]!.t < 90, `首 token 应立即下发（<90ms），实测 ${received[0]!.t}ms`);
    const lastDeltaAt = received[received.length - 1]!.t;
    assert.ok(lastDeltaAt < finishedAt, '最后一段 delta 应先于终态到达');
    assert.ok(
      finishedAt - received[0]!.t >= 180,
      `30 个间隔 10ms 的 token 应跨 ≥180ms 渐进到达，实测跨度 ${finishedAt - received[0]!.t}ms`,
    );
    const deltaRows = readAllEvents(store, run.id).filter((e) => e.type === 'delta').length;
    assert.ok(deltaRows < 25, `30 个间隔 10ms 碎片也应发生时间窗合批（<25 行），实测 ${deltaRows}`);
  } finally {
    await service.shutdown();
    store.close();
  }
});

test('任务中止时已缓冲尚未到窗口的尾字立即 flush 落库，不丢字且计时器被清理', async () => {
  const runner = {
    approveApproval: () => false,
    async *run(opts: { signal?: AbortSignal }) {
      for (const piece of ['缓冲', '正文', '尾字']) yield { type: 'delta', text: piece };
      await new Promise<void>((resolve) => {
        if (opts.signal?.aborted) return resolve();
        opts.signal?.addEventListener('abort', () => resolve(), { once: true });
      });
    },
  };
  const { store, session, service } = makeService(runner);
  try {
    const run = service.create(session, { message: 'abort', harnessProfile: 'freehand' });
    // 等三个碎片已被 runner 吐出并进入执行循环处理
    await new Promise((r) => setTimeout(r, 60));
    service.cancel(run.id, 'default');
    await new Promise<void>((resolve) => {
      const off = service.subscribe(run.id, (ev) => {
        if (ev.type === 'state' && RUN_TERMINAL_SET.has(String(ev.data.status))) {
          off();
          resolve();
        }
      });
    });
    const all = readAllEvents(store, run.id);
    assert.equal(deltaTextOf(all), '缓冲正文尾字');
  } finally {
    await service.shutdown();
    store.close();
  }
});

test('轻量活跃根任务摘要与 status 点查：不拉历史 500 条全文、不含 answer 字段', () => {
  const store = new Store(':memory:');
  const session = store.createSession('test', 'test');
  const base = {
    sessionId: session.id,
    tenantId: 'default',
    providerId: 'test',
    model: 'test',
    depth: 0,
    cost: 0,
    tokensIn: 0,
    tokensOut: 0,
    authorization: { profile: 'standard', workspace: process.cwd(), readOnly: false, network: false, tools: [] } as never,
    createdAt: Date.now(),
    updatedAt: Date.now(),
  };
  try {
    for (let i = 0; i < 120; i++) {
      store.runs.create({
        ...base,
        id: `done-${i}`,
        rootId: `done-${i}`,
        objective: `已完成 ${i}`,
        status: 'completed',
        answer: '很长的历史回答'.repeat(500),
      });
    }
    store.runs.create({ ...base, id: 'active-root', rootId: 'active-root', objective: '运行中的主任务', status: 'running' });
    store.runs.create({
      ...base,
      id: 'active-child',
      rootId: 'active-root',
      parentId: 'active-root',
      objective: '子任务',
      status: 'running',
    });
    const summaries = store.runs.activeRootSummaries('default', session.id);
    assert.equal(summaries.length, 1, '只返回活跃根任务，排除子任务与历史终态任务');
    assert.equal(summaries[0]!.id, 'active-root');
    assert.equal(summaries[0]!.status, 'running');
    assert.ok(!('answer' in summaries[0]!), '摘要不得携带 answer 全文字段');
    assert.ok(Buffer.byteLength(JSON.stringify(summaries)) < 2048, '摘要响应字节数应在 KB 级以内');
    assert.equal(store.runs.status('active-root', 'default'), 'running');
    assert.equal(store.runs.status('missing-run', 'default'), undefined);
  } finally {
    store.close();
  }
});
