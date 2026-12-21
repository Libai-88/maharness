/** Delegation capacity and accounting contracts. */
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Budget, classifyTask, reserveBudget } from '../budget';

const tmp = () => mkdtempSync(join(tmpdir(), 'mh-budget-'));

describe('委派次数与模型方法独立', () => {
  test('同会话连续委派不受时间窗口次数限制', () => {
    const budget = new Budget(1);
    for (let i = 0; i < 100; i++) {
      const reservation = budget.consumeSubagentQuota('s');
      assert.equal(reservation.allowed, true);
      reservation.refund?.();
      reservation.refund?.();
      budget.consumeSubagent();
    }
    assert.equal(budget.subagentQuota().allowed, true);
  });
  test('画像分类稳定', () => {
    assert.equal(classifyTask('代码 bug'), '代码');
  });
});

describe('并行预算预留与结算', () => {
  test('份额总和等于预算，实际消耗后释放未用部分', () => {
    const r = reserveBudget(1, 3);
    assert.equal(
      r.shares.reduce((a, b) => a + b, 0),
      1,
    );
    assert.equal(r.reserved, 1);
    assert.equal(r.settle(0, 0.1).refund, r.shares[0] - 0.1);
    assert.equal(r.settle(0, 0.2).actual, 0, '重复结算幂等');
    assert.equal(r.settle(1, 0.2).actual, 0.2);
    assert.ok(r.remaining <= 0.7 + 1e-9);
  });
  test('非法预算与空任务不产生负份额', () => {
    assert.deepEqual(reserveBudget(-1, 2).shares, [0, 0]);
    assert.deepEqual(reserveBudget(1, 0).shares, []);
  });
  test('非有限分支数不抛 RangeError（并行调用不得被参数异常打崩）', () => {
    // 旧实现 Math.floor(NaN) 仍是 NaN，new Array(NaN) 直接抛 RangeError。
    for (const count of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
      assert.doesNotThrow(() => reserveBudget(1, count), `count=${String(count)} 不应抛错`);
      const r = reserveBudget(1, count);
      assert.deepEqual(r.shares, [], '无有效分支时不分配份额');
      assert.equal(r.reserved, 1);
    }
    assert.deepEqual(reserveBudget(1, 2.7).shares, [0.5, 0.5], '小数分支数向下取整');
  });
  test('结算越界索引与非有限实际消耗都安全返回', () => {
    const r = reserveBudget(1, 2);
    assert.deepEqual(r.settle(9, 0.1), { reserved: 0, actual: 0, refund: 0 }, '越界索引无副作用');
    assert.equal(r.settle(0, Number.NaN).actual, 0, 'NaN 消耗按 0 记账');
    assert.equal(r.settle(0, 0.1).actual, 0, '重复结算幂等');
  });
});

describe('并行子任务全局并发上限', () => {
  test('子代理、审查与并行批次共用原子槽位，release 幂等', () => {
    const dir = tmp();
    try {
      const budget = new Budget(24, join(dir, 'task-profile.json'));
      const releaseA = budget.reserveSubagentSlots(8)!;
      const releaseB = budget.reserveSubagentSlots(8)!;
      assert.equal(budget.activeSubagentCount(), 16);
      assert.equal(budget.reserveSubagentSlots(1), undefined);
      releaseA();
      releaseA();
      assert.equal(budget.activeSubagentCount(), 8);
      const releaseC = budget.reserveSubagentSlots(8);
      assert.ok(releaseC);
      releaseB();
      releaseC();
      assert.equal(budget.activeSubagentCount(), 0);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('重叠压力：100 个并发申请最多允许 16 个活动槽位，最终完全释放', async () => {
    const dir = tmp();
    try {
      const budget = new Budget(24, join(dir, 'task-profile.json'));
      let peak = 0;
      const releases: (() => void)[] = [];
      await Promise.all(
        Array.from({ length: 100 }, async () => {
          await Promise.resolve();
          const release = budget.reserveSubagentSlots(1);
          if (release) {
            releases.push(release);
            peak = Math.max(peak, budget.activeSubagentCount());
          }
        }),
      );
      assert.equal(releases.length, 16);
      assert.equal(peak, 16);
      for (const release of releases) release();
      assert.equal(budget.activeSubagentCount(), 0);
      const finalRelease = budget.reserveSubagentSlots(16);
      assert.ok(finalRelease, '释放后应可重新取得完整容量');
      finalRelease?.();
      assert.equal(budget.activeSubagentCount(), 0);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('任务画像落盘', () => {
  test('save 取消防抖并立即写出，供内核停止时冲刷', () => {
    const dir = tmp();
    try {
      const file = join(dir, 'task-profile.json');
      const budget = new Budget(24, file);
      budget.recordTask({ type: '代码', turns: 3, cost: 0.01, failed: false, ts: Date.now() });
      assert.equal(existsSync(file), false, '防抖窗口内不应立即写盘');
      budget.save();
      assert.equal(existsSync(file), true, 'save 必须立即落盘');
      assert.equal(JSON.parse(readFileSync(file, 'utf8')).tasks.length, 1);
      budget.save();
      assert.equal(JSON.parse(readFileSync(file, 'utf8')).tasks.length, 1, '重复 save 不应重复写入');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('未绑定落盘路径时 save 为无操作', () => {
    const budget = new Budget();
    budget.recordTask({ type: '问答', turns: 1, cost: 0, failed: false, ts: Date.now() });
    assert.doesNotThrow(() => budget.save());
    assert.equal(budget.taskProfile().length, 1);
  });
});
