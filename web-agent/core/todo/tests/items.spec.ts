import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { ItemError, PersonalItems } from '../items';
import { registerItemTools } from '../item-tools';
import { blank, taskDefaults } from '../../../plugins/workbench/model';
const fixture = () => {
  const root = mkdtempSync(join(tmpdir(), 'maharness-items-'));
  return { root, items: new PersonalItems(root), clean: () => rmSync(root, { recursive: true, force: true }) };
};
const code = (expected: string) => (error: unknown) => error instanceof ItemError && error.code === expected;
test('item_create exposes natural fields without requiring operationId', async () => {
  const f = fixture();
  try {
    const registered: unknown[] = [];
    registerItemTools(
      {
        register(capability: unknown) {
          registered.push(capability);
          return () => {};
        },
      } as never,
      f.items,
    );
    const tool = (
      registered as Array<{
        kind: string;
        tool?: {
          name: string;
          parameters: { required: string[]; properties: Record<string, { description?: string }> };
          handler(args: unknown, context: unknown): Promise<{ ok: boolean }>;
        };
      }>
    ).find((item) => item.kind === 'tool' && item.tool?.name === 'item_create')?.tool;
    assert.ok(tool);
    assert.deepEqual(tool!.parameters.required, ['title']);
    assert.match(tool!.parameters.properties.prio?.description ?? '', /优先级/);
    const result = await tool!.handler(
      { title: '提交笔记', due: '2026-11-17', dueTime: '18:30', timeZone: 'Asia/Shanghai' },
      { tenantId: 'default' },
    );
    assert.equal(result.ok, true);
    assert.equal(f.items.list('default')[0]?.title, '提交笔记');
  } finally {
    f.clean();
  }
});
test('item_create normalizes priority and date-time aliases while preserving structured failures', async () => {
  const f = fixture();
  try {
    const registered: unknown[] = [];
    registerItemTools(
      {
        register(capability: unknown) {
          registered.push(capability);
          return () => {};
        },
      } as never,
      f.items,
    );
    const entry = (
      registered as Array<{
        kind: string;
        tool?: {
          name: string;
          handler(
            args: unknown,
            context: unknown,
          ): Promise<{ ok: boolean; data?: unknown; failure?: { code: string; retryable: boolean }; error?: string }>;
        };
      }>
    ).find((item) => item.kind === 'tool' && item.tool?.name === 'item_create');
    if (!entry?.tool) throw new Error('item_create 工具未注册');
    const tool = entry.tool;
    const created = await tool.handler(
      {
        title: '提交笔记',
        dueDate: '2026-11-17T18:30:00+08:00',
        timezone: 'Asia/Shanghai',
        priority: '高',
      },
      { tenantId: 'default' },
    );
    assert.equal(created.ok, true);
    const item = f.items.list('default')[0]!;
    assert.equal(item.due, '2026-11-17');
    assert.equal(item.dueTime, '18:30');
    assert.equal(item.prio, 2);
    assert.equal(item.timeZone, 'Asia/Shanghai');

    const invalid = await tool.handler({ title: '错误日期', due: '2026-02-30' }, { tenantId: 'default' });
    assert.equal(invalid.ok, false);
    assert.equal(invalid.failure?.code, 'INVALID_DATE');
    assert.equal(invalid.failure?.retryable, true);
    assert.equal(invalid.error, '日期无效');
  } finally {
    f.clean();
  }
});
test('personal items persist across restart, isolate tenants and deduplicate operations', () => {
  const f = fixture();
  try {
    const args = { title: '写周报', timeZone: 'Asia/Shanghai', operationId: 'one' };
    const item = f.items.create('a', args, 'source');
    assert.equal(f.items.create('a', args, 'source').id, item.id);
    assert.throws(() => f.items.create('a', { ...args, title: '另一个' }, 'source'), code('IDEMPOTENCY_CONFLICT'));
    assert.equal(f.items.list('b').length, 0);
    assert.throws(() => f.items.get('b', item.id), code('ITEM_NOT_FOUND'));
    const restarted = new PersonalItems(f.root);
    assert.equal(restarted.get('a', item.id).sourceSessionId, 'source');
    assert.equal(restarted.get('a', item.id).due, '');
  } finally {
    f.clean();
  }
});
test('version conflict and invalid edits preserve the saved item', () => {
  const f = fixture();
  try {
    const item = f.items.create('default', { title: '复习' });
    const changed = f.items.update('default', item.id, item.revision, { note: '已整理' });
    assert.throws(() => f.items.update('default', item.id, item.revision, { title: '覆盖' }), code('VERSION_CONFLICT'));
    for (const patch of [
      { due: '2026-99-01' },
      { due: '2026-02-30' },
      { dueTime: '12:00' },
      { timeZone: 'bad/zone' },
      { materials: [{ id: 'file', version: 'no' }] },
      { title: '' },
    ])
      assert.throws(() => f.items.update('default', item.id, changed.revision, patch));
    assert.equal(f.items.get('default', item.id).note, '已整理');
  } finally {
    f.clean();
  }
});
test('blockedBy 校验引用与环，完成保护且重复任务不继承依赖', () => {
  const f = fixture();
  try {
    const blocker = f.items.create('default', { title: '设计接口' });
    const dependent = f.items.create('default', { title: '联调', blockedBy: [blocker.id], repeat: 'daily', due: '2026-12-28' });
    assert.deepEqual(dependent.blockedBy, [blocker.id]);
    assert.throws(() => f.items.create('default', { title: '悬空', blockedBy: ['missing'] }), code('INVALID_DEPENDENCY'));
    assert.throws(() => f.items.create('default', { title: '非数组', blockedBy: 'x' as never }), code('INVALID_DEPENDENCY'));
    assert.throws(
      () => f.items.update('default', blocker.id, f.items.get('default', blocker.id).revision, { blockedBy: [dependent.id] }),
      code('INVALID_DEPENDENCY'),
    );
    assert.throws(() => f.items.update('default', dependent.id, dependent.revision, { lifecycle: 'done' }), code('ITEM_BLOCKED'));
    assert.equal(f.items.get('default', dependent.id).lifecycle, 'todo');
    const current = f.items.get('default', dependent.id);
    assert.throws(
      () => f.items.update('default', dependent.id, current.revision, { blockedBy: [dependent.id] }),
      code('INVALID_DEPENDENCY'),
    );
    const snapshot = f.items.workspace('default');
    const wire = snapshot.data.tasks.find((task) => task.id === dependent.id)!;
    wire.done = true;
    assert.throws(() => f.items.saveWorkspace('default', snapshot.data, snapshot.revision), code('ITEM_BLOCKED'));
    const doneBlocker = f.items.update('default', blocker.id, f.items.get('default', blocker.id).revision, { lifecycle: 'done' });
    assert.equal(doneBlocker.lifecycle, 'done');
    const completed = f.items.update('default', dependent.id, current.revision, { lifecycle: 'done' });
    assert.equal(completed.lifecycle, 'done');
    const next = f.items.list('default').find((item) => item.id !== dependent.id && item.title === '联调');
    assert.ok(next);
    assert.deepEqual(next!.blockedBy, []);
  } finally {
    f.clean();
  }
});
test('blockedBy 引入前落库的旧任务不阻塞 item_create、依赖更新与完成保护', async () => {
  const f = fixture();
  try {
    f.items.create('default', { title: '占位' });
    const legacyData = blank();
    const legacyA = taskDefaults({ id: 'legacy-a', title: '旧任务A' }) as Record<string, unknown>;
    const legacyB = taskDefaults({ id: 'legacy-b', title: '旧任务B' }) as Record<string, unknown>;
    delete legacyA.blockedBy;
    delete legacyB.blockedBy;
    legacyData.tasks.push(legacyA as never, legacyB as never);
    const db = new Database(join(f.root, 'personal-items.sqlite'));
    try {
      db.prepare('UPDATE workspaces SET revision=?, data=? WHERE tenant=?').run(3, JSON.stringify(legacyData), 'default');
    } finally {
      db.close();
    }

    const registered: unknown[] = [];
    registerItemTools(
      {
        register(capability: unknown) {
          registered.push(capability);
          return () => {};
        },
      } as never,
      f.items,
    );
    const tool = (
      registered as Array<{
        kind: string;
        tool?: {
          name: string;
          handler(args: unknown, context: unknown): Promise<{ ok: boolean; error?: string; data?: any }>;
        };
      }>
    ).find((item) => item.kind === 'tool' && item.tool?.name === 'item_create')?.tool;
    assert.ok(tool);
    const created = await tool!.handler({ title: '工作台新待办' }, { tenantId: 'default' });
    assert.equal(created.ok, true, `旧数据下 item_create 应成功，实际返回: ${JSON.stringify(created)}`);
    assert.deepEqual(
      f.items
        .list('default')
        .map((item) => item.blockedBy)
        .every(Array.isArray),
      true,
    );

    const newId = created.data!.id as string;
    const linked = f.items.update('default', newId, created.data!.revision as number, { blockedBy: ['legacy-a'] });
    assert.deepEqual(linked.blockedBy, ['legacy-a']);
    assert.throws(() => f.items.update('default', newId, linked.revision, { lifecycle: 'done' }), code('ITEM_BLOCKED'));
    const legacyDone = f.items.update('default', 'legacy-a', f.items.get('default', 'legacy-a').revision, { lifecycle: 'done' });
    assert.equal(legacyDone.lifecycle, 'done');
  } finally {
    f.clean();
  }
});
test('workbench validation failures use a retryable stable code', () => {
  const f = fixture();
  try {
    assert.throws(() => f.items.createNote('a', { text: '记'.repeat(1201) }), code('INVALID_WORKBENCH'));
    assert.throws(() => f.items.createProject('a', { name: '项'.repeat(201) }), code('INVALID_WORKBENCH'));
    assert.deepEqual(f.items.workspace('a').data.notes, []);
    assert.deepEqual(f.items.workspace('a').data.projects, []);
  } finally {
    f.clean();
  }
});
test('run evidence moves the matching item to review; edits protect newer requests', () => {
  const f = fixture();
  try {
    const item = f.items.create('a', { title: '整理资料' });
    f.items.executionIntent('a', item.id, 'request', item.revision);
    f.items.attach('a', item.id, 'run', item.revision);
    f.items.attach('a', item.id, 'run', item.revision);
    assert.equal(f.items.attempts('a', item.id).length, 1);
    assert.equal(f.items.executionIntent('a', item.id, 'request', 99), item.revision);
    assert.equal(f.items.review('a', item.id, item.revision).lifecycle, 'review');
    const reopened = f.items.update('a', item.id, f.items.get('a', item.id).revision, { lifecycle: 'todo', note: '补充要求' });
    assert.equal(f.items.review('a', item.id, item.revision).revision, reopened.revision);
    assert.equal(f.items.get('a', item.id).lifecycle, 'todo');
  } finally {
    f.clean();
  }
});
test('completion creates exactly one next repeat; archived items stay out of active workbench', () => {
  const f = fixture();
  try {
    const item = f.items.create('a', { title: '周报', due: '2026-11-16', dueTime: '09:30', repeat: 'weekly' });
    const done = f.items.update('a', item.id, item.revision, { lifecycle: 'done' });
    f.items.update('a', item.id, done.revision, { lifecycle: 'done' });
    assert.equal(f.items.list('a').length, 2);
    assert.equal(f.items.list('a')[1].due, '2026-11-23');
    const archived = f.items.update('a', f.items.list('a')[1].id, 1, { lifecycle: 'archived' });
    assert.equal(archived.status, 'cancel');
  } finally {
    f.clean();
  }
});
test('workbench edits stay tenant scoped, share versions and preserve system links', () => {
  const f = fixture();
  try {
    let item = f.items.create('default', { title: '准备材料' }, 'source');
    item = f.items.update('default', item.id, item.revision, { executionSessionId: 'execution' });
    const snapshot = f.items.workspace('default');
    snapshot.data.tasks[0].title = '准备汇报';
    snapshot.data.tasks[0].executionSessionId = 'spoofed';
    const saved = f.items.saveWorkspace('default', snapshot.data, snapshot.revision);
    assert.equal(f.items.get('default', item.id).title, '准备汇报');
    assert.equal(f.items.get('default', item.id).executionSessionId, 'execution');
    assert.throws(() => f.items.saveWorkspace('default', snapshot.data, snapshot.revision), code('VERSION_CONFLICT'));
    const empty = blank();
    f.items.saveWorkspace('default', empty, saved.revision);
    assert.equal(f.items.get('default', item.id).lifecycle, 'archived');
    assert.equal(f.items.get('default', item.id).status, 'cancel');
    const tenantItem = f.items.create('a', { title: '租户事项' });
    const tenantSnapshot = f.items.workspace('a');
    tenantSnapshot.data.tasks[0].title = '租户事项已更新';
    f.items.saveWorkspace('a', tenantSnapshot.data, tenantSnapshot.revision);
    assert.equal(f.items.get('a', tenantItem.id).title, '租户事项已更新');
    assert.equal(f.items.list('default').length, 1);
  } finally {
    f.clean();
  }
});
test('server migration backs up originals, merges versions and strips sample records once', () => {
  const root = mkdtempSync(join(tmpdir(), 'maharness-migrate-'));
  try {
    const legacy = {
      tasks: [{ id: 'legacy', title: '旧安排', date: '2026-11-20', time: '10:00', notes: '旧说明', projectId: 'p' }],
      projects: [{ id: 'p', name: '课题', desc: '开题' }],
    };
    writeFileSync(join(root, 'workbench.json'), JSON.stringify(legacy));
    mkdirSync(join(root, 'workbench-bridge'));
    writeFileSync(
      join(root, 'workbench-bridge', 'workbench-data.json'),
      JSON.stringify({ ...blank(), tasks: [taskDefaults({ id: 'sample', title: '示例', _s: true })] }),
    );
    const items = new PersonalItems(root),
      list = items.list('default');
    assert.equal(list.length, 1);
    assert.equal(list[0].due, '2026-11-20');
    assert.equal(list[0].dueTime, '10:00');
    assert.equal(list[0].pid, 'p');
    assert.deepEqual(JSON.parse(readFileSync(join(root, 'workbench.json.before-items'), 'utf8')), legacy);
    assert.equal(new PersonalItems(root).list('default').length, 1);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
test('corrupt migration reports failure without overwriting the input; quota failure rolls back', () => {
  const f = fixture();
  try {
    writeFileSync(join(f.root, 'workbench.json'), '{broken');
    assert.throws(() => f.items.list('default'), code('MIGRATION_FAILED'));
    assert.equal(readFileSync(join(f.root, 'workbench.json'), 'utf8'), '{broken');
    const limited = new PersonalItems(f.root, undefined, {
      assertWritable() {
        throw new Error('quota');
      },
      invalidate() {},
    });
    assert.throws(() => limited.create('other', { title: 'blocked' }), /quota/);
    assert.equal(f.items.list('other').length, 0);
  } finally {
    f.clean();
  }
});
test('legacy cards convert explicitly once and keep their source session', () => {
  const f = fixture();
  try {
    const card = { id: 'card', title: '历史任务', status: 'done', priority: 'high', sessionId: 'origin' };
    const item = f.items.importLegacy('a', card);
    assert.equal(item.lifecycle, 'done');
    assert.equal(f.items.importLegacy('a', card).id, item.id);
    assert.equal(f.items.list('a').length, 1);
    assert.equal(item.sourceSessionId, 'origin');
  } finally {
    f.clean();
  }
});
