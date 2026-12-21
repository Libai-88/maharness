/**
 * kernel/tests/lifecycle.spec.ts —— 内核反复启停的稳定性回归
 *
 * 守住四条「stop 之后世界必须回到可再启动的状态」的不变量：
 *   1. stop → start 后插件能力重建（旧实现把 stopped 当已就绪，重启后插件集体失效）；
 *   2. 用户 disable 的插件不被一次重启静默恢复；
 *   3. stop 后目录监听不再触发重载（旧实现泄漏 watcher，已停止的内核仍在热重载）；
 *   4. 防抖窗口内的显式配置改动在 stop 时落盘，且进程级钩子不随启停累积。
 */
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Kernel } from '../index';

function pluginSource(name: string): string {
  return `export default {
  id: '${name}', name: '${name}', version: '0.1.0',
  onLoad(ctx) {
    ctx.register({
      kind: 'tool',
      tool: {
        name: '${name}_tool', version: '1.0.0', description: 'probe', permissions: [],
        parameters: { type: 'object', properties: {} }, outputSchema: { type: 'object' },
        sideEffect: 'read',
        async handler() { return { ok: true }; },
      },
    });
  },
};`;
}

function setup() {
  const root = mkdtempSync(join(tmpdir(), 'mh-kernel-lifecycle-'));
  const core = join(root, 'core');
  const user = join(root, 'plugins');
  mkdirSync(core, { recursive: true });
  mkdirSync(user, { recursive: true });
  const add = (id: string, dir = core) => {
    const target = join(dir, id);
    mkdirSync(target, { recursive: true });
    writeFileSync(
      join(target, 'plugin.json'),
      JSON.stringify({
        apiVersion: 2,
        id,
        name: id,
        version: '0.1.0',
        entry: 'index.ts',
        permissions: { capabilities: { tool: ['*'], listener: ['*'], persona: ['*'] } },
      }),
    );
    writeFileSync(join(target, 'index.ts'), pluginSource(id));
  };
  return {
    root,
    core,
    user,
    add,
    kernel: () => new Kernel(root, {}, { corePluginsDir: core, userPluginsDir: user, dataDir: join(root, 'data') }),
    cleanup: () => rmSync(root, { recursive: true, force: true }),
  };
}

const toolNames = (kernel: Kernel) =>
  kernel.plugins
    .capabilities('tool')
    .map((entry) => entry.tool.name)
    .sort();

describe('内核启停生命周期', () => {
  test('stop 后重新 start 会重建插件能力，并支持多轮启停', async () => {
    const f = setup();
    f.add('probe');
    const kernel = f.kernel();
    try {
      await kernel.start();
      assert.deepEqual(toolNames(kernel), ['probe_tool'], '首次启动应提供能力');

      await kernel.stop();
      assert.deepEqual(toolNames(kernel), [], '停止后能力必须全部撤离');

      for (let cycle = 1; cycle <= 3; cycle++) {
        await kernel.start();
        assert.deepEqual(toolNames(kernel), ['probe_tool'], `第 ${cycle} 次重启后能力应恢复`);
        assert.equal(
          kernel.plugins.list().find((p) => p.manifest.id === 'probe')?.state,
          'started',
          `第 ${cycle} 次重启后插件应处于 started`,
        );
        await kernel.stop();
      }
    } finally {
      await kernel.stop().catch(() => undefined);
      f.cleanup();
    }
  });

  test('用户停用的插件不会因内核重启而被静默恢复', async () => {
    const f = setup();
    f.add('kept');
    f.add('disabled');
    const kernel = f.kernel();
    try {
      await kernel.start();
      assert.deepEqual(toolNames(kernel), ['disabled_tool', 'kept_tool']);

      await kernel.plugins.disable('disabled');
      assert.deepEqual(toolNames(kernel), ['kept_tool']);

      await kernel.stop();
      await kernel.start();
      assert.deepEqual(toolNames(kernel), ['kept_tool'], '重启只应恢复因内核关闭而停止的插件');

      await kernel.plugins.enable('disabled');
      assert.deepEqual(toolNames(kernel), ['disabled_tool', 'kept_tool'], '显式启用后应恢复');
    } finally {
      await kernel.stop().catch(() => undefined);
      f.cleanup();
    }
  });

  test('重复 start 不叠加目录监听，stop 之后不再触发插件重载', async () => {
    const f = setup();
    f.add('live', f.user);
    const kernel = f.kernel();
    try {
      await kernel.start();
      await kernel.start();
      let reloads = 0;
      kernel.bus.on('plugin.reloaded', () => {
        reloads++;
      });
      await kernel.stop();

      writeFileSync(join(f.user, 'live', 'index.ts'), pluginSource('live_after_stop'));
      await new Promise((resolve) => setTimeout(resolve, 900));
      assert.equal(reloads, 0, '已停止的内核不得继续热重载插件');
      assert.deepEqual(toolNames(kernel), [], '停止后不应重新出现能力');
    } finally {
      await kernel.stop().catch(() => undefined);
      f.cleanup();
    }
  });

  test('stop 冲刷防抖中的显式配置改动，且进程退出钩子不随启停累积', async () => {
    const f = setup();
    const kernel = f.kernel();
    try {
      await kernel.start();
      kernel.config.setPersistent('agent.maxTurns', 7);
      const configFile = join(f.root, 'config.json');
      assert.equal(existsSync(configFile), false, '防抖窗口内不应立即写盘');

      await kernel.stop();
      assert.equal(existsSync(configFile), true, 'stop 必须把待落盘配置写出');
      assert.equal(JSON.parse(readFileSync(configFile, 'utf8')).agent?.maxTurns, 7);

      // 以首个完整周期后的计数为基准：测试运行器自身也会增删 exit 监听器，
      // 绝对值不稳定，但「反复启停是否持续累积」必须为否。
      await kernel.start();
      await kernel.stop();
      const settled = process.listenerCount('exit');
      for (let cycle = 0; cycle < 3; cycle++) {
        await kernel.start();
        await kernel.stop();
        assert.equal(process.listenerCount('exit'), settled, `第 ${cycle + 1} 次重启后不得累积 exit 监听器`);
      }
    } finally {
      await kernel.stop().catch(() => undefined);
      f.cleanup();
    }
  });

  test('stop 冲刷防抖中的任务画像', async () => {
    const f = setup();
    const kernel = f.kernel();
    const profile = join(f.root, 'data', 'task-profile.json');
    try {
      await kernel.start();
      kernel.budget.recordTask({ type: '代码', turns: 2, cost: 0, failed: false, ts: Date.now() });
      assert.equal(existsSync(profile), false, '防抖窗口内不应立即写盘');

      await kernel.stop();
      assert.equal(existsSync(profile), true, 'stop 必须把任务画像写出');
      assert.equal(JSON.parse(readFileSync(profile, 'utf8')).tasks.length, 1);
    } finally {
      await kernel.stop().catch(() => undefined);
      f.cleanup();
    }
  });
});
