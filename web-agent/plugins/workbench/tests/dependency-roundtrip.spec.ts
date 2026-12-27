import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PersonalItems } from '../../../core/todo/items';
import { blank, mergeState, normalize, removeRecords, restoreRecord, taskDefaults } from '../model';

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'mh-wb-deps-'));
  return { root, items: new PersonalItems(root), clean: () => rmSync(root, { recursive: true, force: true }) };
}

function baseState() {
  const state = blank();
  state.projects.push({ id: 'p1', name: '发布', stage: '收尾', next: '验收', blocker: '', status: 'active', updatedAt: 10 });
  state.tasks.push(
    taskDefaults({
      id: 'a',
      title: '准备素材',
      pid: 'p1',
      updatedAt: 10,
      createdAt: 10,
      repeat: 'daily',
      due: '2026-12-27',
    }),
    taskDefaults({ id: 'b', title: '整理依赖', blockedBy: ['a'], updatedAt: 20, createdAt: 20 }),
    taskDefaults({ id: 'c', title: '发布内容', blockedBy: ['b'], updatedAt: 30, createdAt: 30 }),
  );
  return normalize(state);
}

describe('工作台依赖导入导出与归档/删除清理', () => {
  it('导出 JSON 保留 blockedBy，导入合并后保持依赖并清理悬空/自引用/环', () => {
    const f = fixture();
    try {
      const initial = baseState();
      f.items.saveWorkspace('default', initial, f.items.workspace('default').revision);
      const exported = JSON.parse(JSON.stringify(f.items.workspace('default').data));
      assert.deepEqual(exported.tasks.find((task: { id: string }) => task.id === 'b').blockedBy, ['a']);
      assert.deepEqual(exported.tasks.find((task: { id: string }) => task.id === 'c').blockedBy, ['b']);

      // 新环境导入：依赖完整保留，新增任务可引用既有任务；悬空/自引用被清理。
      const incoming = normalize({
        ...exported,
        tasks: [
          ...exported.tasks,
          taskDefaults({ id: 'd', title: '新任务', blockedBy: ['a', 'missing', 'd'], updatedAt: 40, createdAt: 40 }),
        ],
      });
      const imported = f.items.saveWorkspace('imported', incoming, 0, true);
      assert.deepEqual(imported.data.tasks.find((task) => task.id === 'b')?.blockedBy, ['a']);
      assert.deepEqual(imported.data.tasks.find((task) => task.id === 'c')?.blockedBy, ['b']);
      assert.deepEqual(imported.data.tasks.find((task) => task.id === 'd')?.blockedBy, ['a']);

      // 合并冲突：较新版本胜出；较旧版本不会覆盖本地依赖。
      const localB = imported.data.tasks.find((task) => task.id === 'b')!;
      localB.blockedBy = ['a'];
      localB.updatedAt = 200;
      f.items.saveWorkspace('imported', imported.data, imported.revision);
      const stale = normalize({
        ...exported,
        tasks: exported.tasks.map((task: { id: string; updatedAt: number }) =>
          task.id === 'b' ? { ...task, blockedBy: ['missing'], updatedAt: 100 } : task,
        ),
      });
      const merged = f.items.saveWorkspace('imported', stale, f.items.workspace('imported').revision, true);
      assert.deepEqual(merged.data.tasks.find((task) => task.id === 'b')?.blockedBy, ['a']);
      assert.deepEqual(merged.data.tasks.find((task) => task.id === 'c')?.blockedBy, ['b']);
    } finally {
      f.clean();
    }
  });

  it('删除任务后归档并清理其它任务的 blockedBy，依赖更新带 updatedAt/revision 变化', () => {
    const f = fixture();
    try {
      const saved = f.items.saveWorkspace('default', baseState(), f.items.workspace('default').revision);
      const beforeB = saved.data.tasks.find((task) => task.id === 'b')!;
      const beforeBRevision = (beforeB as unknown as { revision: number }).revision;
      const next = normalize({ ...saved.data, tasks: saved.data.tasks.filter((task) => task.id !== 'a') });
      const after = f.items.saveWorkspace('default', next, saved.revision);
      const archivedA = after.data.tasks.find((task) => task.id === 'a')!;
      assert.equal((archivedA as unknown as { lifecycle: string }).lifecycle, 'archived');
      assert.equal(archivedA.status, 'cancel');
      const afterB = after.data.tasks.find((task) => task.id === 'b')!;
      assert.deepEqual(afterB.blockedBy, []);
      assert.ok(afterB.updatedAt > beforeB.updatedAt);
      assert.equal((afterB as unknown as { revision: number }).revision, beforeBRevision + 1);
      // c 仍等待 b（b 还在），不被误清理；b 完成后 c 可完成。
      assert.deepEqual(after.data.tasks.find((task) => task.id === 'c')?.blockedBy, ['b']);
    } finally {
      f.clean();
    }
  });

  it('归档/取消前置任务（items.update）同样清理依赖并更新依赖方版本', () => {
    const f = fixture();
    try {
      f.items.saveWorkspace('default', baseState(), f.items.workspace('default').revision);
      const a = f.items.get('default', 'a');
      const bBefore = f.items.get('default', 'b');
      const updated = f.items.update('default', 'a', a.revision, { lifecycle: 'archived' });
      assert.equal(updated.lifecycle, 'archived');
      const bAfter = f.items.get('default', 'b');
      assert.deepEqual(bAfter.blockedBy, []);
      assert.ok(bAfter.updatedAt >= bBefore.updatedAt);
      assert.ok(bAfter.revision > bBefore.revision);
      assert.deepEqual(f.items.get('default', 'c').blockedBy, ['b']);

      // 恢复任务后依赖关系不会凭空恢复（避免指向已归档项的隐式阻塞）。
      const restored = f.items.update('default', 'a', f.items.get('default', 'a').revision, { lifecycle: 'todo', status: 'todo' });
      assert.equal(restored.lifecycle, 'todo');
      assert.deepEqual(f.items.get('default', 'b').blockedBy, []);
    } finally {
      f.clean();
    }
  });

  it('重复任务副本不继承 blockedBy，导入数据中的归档依赖会被收敛', () => {
    const f = fixture();
    try {
      const saved = f.items.saveWorkspace('default', baseState(), f.items.workspace('default').revision);
      const a = f.items.get('default', 'a');
      f.items.update('default', 'a', a.revision, { lifecycle: 'done' });
      const b = f.items.get('default', 'b');
      f.items.update('default', 'b', b.revision, { lifecycle: 'done' });
      const tasks = f.items.workspace('default').data.tasks;
      const copy = tasks.find((task) => task.title === '准备素材' && task.id !== 'a');
      assert.ok(copy, '重复任务应生成下一次副本');
      assert.deepEqual(copy!.blockedBy, []);

      const imported = normalize({
        ...saved.data,
        tasks: [
          { ...taskDefaults({ id: 'arch', title: '归档项', status: 'cancel', updatedAt: 50 }), lifecycle: 'archived', updatedAt: 50 },
          taskDefaults({ id: 'dep', title: '依赖方', blockedBy: ['arch', 'live'], updatedAt: 60 }),
          taskDefaults({ id: 'live', title: '活跃项', updatedAt: 60 }),
        ],
      });
      assert.deepEqual(imported.tasks.find((task) => task.id === 'dep')?.blockedBy, ['live']);
    } finally {
      f.clean();
    }
  });

  it('项目删除只清空归属并保留任务依赖，恢复项目重新挂回任务', () => {
    const state = baseState();
    removeRecords(state, 'proj', ['p1']);
    assert.deepEqual(state.tasks.find((task) => task.id === 'a')?.pid, '');
    assert.deepEqual(state.tasks.find((task) => task.id === 'b')?.blockedBy, ['a']);
    restoreRecord(state, 'p1');
    assert.equal(state.tasks.find((task) => task.id === 'a')?.pid, 'p1');
    assert.deepEqual(state.tasks.find((task) => task.id === 'c')?.blockedBy, ['b']);
  });

  it('合并导入对循环依赖做确定性收敛且保留合法边', () => {
    const local = baseState();
    const remote = normalize({
      ...blank(),
      tasks: [
        taskDefaults({ id: 'x', title: 'X', blockedBy: ['y'], updatedAt: 100 }),
        taskDefaults({ id: 'y', title: 'Y', blockedBy: ['x'], updatedAt: 100 }),
        taskDefaults({ id: 'z', title: 'Z', blockedBy: ['x'], updatedAt: 100 }),
      ],
    });
    const merged = mergeState(local, remote);
    const x = merged.tasks.find((task) => task.id === 'x')!;
    const y = merged.tasks.find((task) => task.id === 'y')!;
    const z = merged.tasks.find((task) => task.id === 'z')!;
    assert.equal(x.blockedBy.length + y.blockedBy.length <= 1, true, '循环边应被打破');
    assert.deepEqual(z.blockedBy, ['x']);
    // 重复规范化幂等
    const again = normalize(merged);
    assert.deepEqual(
      again.tasks.map((task) => [task.id, task.blockedBy]).sort(),
      merged.tasks.map((task) => [task.id, task.blockedBy]).sort(),
    );
  });
});
