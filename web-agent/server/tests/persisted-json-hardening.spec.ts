/** 持久化 JSON / SQLite 反序列化兼容回归：旧数据或损坏 JSON 不得引发未包装 TypeError。 */
import assert from 'node:assert/strict';
import Database from 'better-sqlite3';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { PromptTemplateLibrary } from '../../core/mcp/admin-center/prompt-templates';
import { createEvolveState } from '../../core/evolve/state';
import { createUsageLedger } from '../../core/skills/usage';
import todoPlugin from '../../core/todo/index';
import { PersonalItems } from '../../core/todo/items';
import { WorkbenchTemplateStore, applyTemplate } from '../workbench-templates';

test('PersonalItems 快照顶层集合与任务数组字段缺失时 create/createNote/list 不崩溃', () => {
  const dir = mkdtempSync(join(tmpdir(), 'mh-persist-ws-'));
  try {
    const items = new PersonalItems(dir);
    items.create('default', { title: '占位' });
    const legacy = {
      v: 1,
      tasks: [
        {
          id: 't-old',
          title: '旧待办',
          status: 'todo',
          prio: 3,
          due: '',
          repeat: 'none',
          remind: 'none',
          done: false,
          createdAt: 1,
          updatedAt: 1,
        },
      ],
      // 故意缺失顶层 notes / projects / diary，以及任务的 tags / subs / blockedBy
    };
    const db = new Database(join(dir, 'personal-items.sqlite'));
    try {
      db.prepare('UPDATE workspaces SET data=?, revision=1 WHERE tenant=?').run(JSON.stringify(legacy), 'default');
    } finally {
      db.close();
    }
    items.createNote('default', { text: '第一条笔记正文' });
    items.create('default', { title: '第二条待办' });
    const listed = items.list('default');
    assert.equal(listed.length, 2);
    for (const task of listed) {
      assert.ok(Array.isArray(task.tags));
      assert.ok(Array.isArray(task.subs));
      assert.ok(Array.isArray(task.blockedBy));
    }
    assert.equal(typeof items.workspace('default').data.diary, 'object');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('todo 看板迁移容忍 cards 中的 null 与原始值且后续工具调用不崩溃', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'mh-persist-todo-'));
  try {
    writeFileSync(
      join(dir, 'todo.json'),
      JSON.stringify({ cards: [null, 42, { id: 'c1', title: '旧卡', status: 'todo', order: 0, createdAt: 1, updatedAt: 1 }] }),
      'utf8',
    );
    const tools = new Map<string, { handler(args: Record<string, unknown>, tctx: unknown): Promise<{ ok: boolean; data?: any }> }>();
    const ctx = {
      paths: { data: dir },
      kernel: {},
      bus: { emit() {} },
      logger: { info() {}, warn() {} },
      register(cap: { kind: string; tool?: { name: string } }) {
        if (cap.kind === 'tool' && cap.tool) tools.set(cap.tool.name, cap.tool as never);
      },
    };
    todoPlugin.onLoad(ctx as never);
    const listTool = tools.get('todo_list');
    const addTool = tools.get('todo_add');
    assert.ok(listTool && addTool);
    const listed = await listTool.handler({}, { tenantId: 'default', sessionId: 's1' });
    assert.equal(listed.ok, true);
    assert.equal(listed.data.cards.length, 1);
    assert.equal(listed.data.cards[0].id, 'c1');
    const added = await addTool.handler({ title: '新增卡片' }, { tenantId: 'default', sessionId: 's1' });
    assert.equal(added.ok, true);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('createUsageLedger 容忍 null 台账文件与非对象行记录', () => {
  const dir = mkdtempSync(join(tmpdir(), 'mh-persist-usage-'));
  const file = join(dir, 'skill-usage.json');
  try {
    writeFileSync(file, 'null', 'utf8');
    const ledger = createUsageLedger(dir, file);
    try {
      const r = ledger.row('skill-a');
      assert.equal(typeof r.indexShown, 'number');
      r.indexShown++;
      assert.equal(r.indexShown, 1);
    } finally {
      ledger.stop();
    }
    writeFileSync(file, '{"skill-b": 5}', 'utf8');
    const ledger2 = createUsageLedger(dir, file);
    try {
      const r2 = ledger2.row('skill-b');
      r2.reads++;
      assert.equal(r2.reads, 1);
    } finally {
      ledger2.stop();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('createEvolveState 容忍非数组 questions 与非纯对象 toolStats', () => {
  const dir = mkdtempSync(join(tmpdir(), 'mh-persist-evolve-'));
  try {
    writeFileSync(join(dir, 'evolve-state.json'), JSON.stringify({ questions: {}, toolStats: [] }), 'utf8');
    const ctx = { paths: { data: dir } } as never;
    const store = createEvolveState(ctx, dir);
    assert.ok(Array.isArray(store.state.questions));
    assert.ok(store.state.toolStats && !Array.isArray(store.state.toolStats));
    assert.doesNotThrow(() => {
      store.state.questions.find((item) => item.text === 'x');
      store.state.toolStats.bash = { calls: 1, fails: 0, lastFailTs: 0 };
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('WorkbenchTemplateStore 容忍 null/字符串根 JSON 与残缺模板记录', () => {
  const dir = mkdtempSync(join(tmpdir(), 'mh-persist-tpl-'));
  try {
    mkdirSync(join(dir, 'data'), { recursive: true });
    const store = new WorkbenchTemplateStore(dir);
    writeFileSync(join(dir, 'data', 'workbench-governance.json'), 'null', 'utf8');
    assert.deepEqual(store.listTemplates('default'), []);
    assert.doesNotThrow(() => store.snoozeMap('default', Date.now()));
    writeFileSync(
      join(dir, 'data', 'workbench-governance.json'),
      JSON.stringify({
        templates: {
          default: [
            null,
            { id: 'bad1', name: '缺tasks' },
            'junk',
            {
              id: 'ok1',
              name: '好模板',
              timeZone: 'Asia/Shanghai',
              tasks: [
                { title: '甲', relativeBlockers: [99, -1, 'bad'] },
                { title: '乙', relativeBlockers: 'oops' },
              ],
            },
          ],
        },
        snoozes: { default: 'bad' },
      }),
      'utf8',
    );
    const freshStore = new WorkbenchTemplateStore(dir);
    const list = freshStore.listTemplates('default');
    assert.ok(Array.isArray(list));
    assert.equal(list.length, 1);
    assert.ok(list.every((t) => t && typeof t.id === 'string' && Array.isArray(t.tasks)));
    assert.doesNotThrow(() => freshStore.snoozeMap('default', Date.now()));
    const svc = new PersonalItems(join(dir, 'items'));
    const applied = applyTemplate(svc, freshStore, 'default', 'ok1', { baseDate: '2027-01-01' });
    assert.equal(applied.items.length, 2);
    assert.deepEqual(applied.items[0].blockedBy, []);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('PromptTemplateLibrary 收敛持久化脏模板项，list/update/tags 渲染不崩溃', () => {
  const files = new Map<string, string>([
    [
      'mcp-prompt-templates.json',
      JSON.stringify({
        version: 1,
        templates: [null, { id: 'pt_dirty1', title: '日报模板', content: '总结 {{day}}', tags: 'oops', arguments: {} }, { title: '' }],
      }),
    ],
  ]);
  const storage = {
    read: (k: string) => files.get(k) ?? null,
    write: (k: string, v: string) => void files.set(k, v),
    remove: (k: string) => void files.delete(k),
  };
  const lib = new PromptTemplateLibrary(storage);
  const all = lib.list();
  assert.equal(all.length, 1);
  assert.ok(Array.isArray(all[0].tags));
  assert.ok(Array.isArray(all[0].arguments));
  assert.doesNotThrow(() => lib.list({ tag: 'daily' }));
  assert.doesNotThrow(() => lib.list({ query: '日报' }));
  const updated = lib.update(all[0].id, { favorite: true });
  assert.ok(Array.isArray(updated.tags));
});
