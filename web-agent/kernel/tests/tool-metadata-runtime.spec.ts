/**
 * 工具元数据的运行时契约：直接看内核最终暴露给模型的 ToolDef，而不是用正则猜源码块。
 * 源码扫描在“元数据搬进工厂函数”时会误判（parallel 拆分已发生过一次），
 * 这条测试负责守住真正会被模型看到的字段。
 */
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Kernel } from '../index';
import type { ToolDef } from '../types';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));

describe('工具元数据运行时契约', () => {
  let rootDir = '';
  let kernel: Kernel;

  before(async () => {
    rootDir = mkdtempSync(join(tmpdir(), 'mh-tool-contract-'));
    const dataDir = join(rootDir, 'data');
    const userPluginsDir = join(rootDir, 'plugins');
    mkdirSync(dataDir, { recursive: true });
    mkdirSync(userPluginsDir, { recursive: true });
    writeFileSync(join(rootDir, 'config.json'), JSON.stringify({ sandboxRoot: rootDir }));
    kernel = new Kernel(rootDir, {}, { dataDir, userPluginsDir, corePluginsDir: join(ROOT, 'core') });
    await kernel.plugins.loadAll();
  });

  after(async () => {
    await kernel.stop();
    rmSync(rootDir, { recursive: true, force: true });
  });

  function tools(): ToolDef[] {
    return kernel.plugins.capabilities('tool').map(({ tool }) => tool);
  }

  function toolOf(name: string): ToolDef {
    const tool = tools().find((item) => item.name === name);
    assert.ok(tool, `工具 ${name} 应由 core 插件暴露`);
    return tool;
  }

  test('所有已暴露工具都声明 sideEffect，模型侧可见的副作用口径不靠源码猜', () => {
    const missing = tools()
      .filter((tool) => !tool.sideEffect)
      .map((tool) => tool.name);
    assert.deepEqual(missing, []);
  });

  test('长耗时工具在运行时确实带 timeoutMs', () => {
    for (const name of ['run_parallel', 'run_subagent', 'run_review', 'analyze_image']) {
      const tool = toolOf(name);
      assert.ok((tool.timeoutMs ?? 0) > 0, `${name} 应声明 timeoutMs，实际 ${String(tool.timeoutMs)}`);
    }
  });

  test('run_parallel 的关键元数据完整，工厂重构不能把字段留在源码块外', () => {
    const tool = toolOf('run_parallel');
    assert.equal(tool.sideEffect, 'external');
    assert.equal(tool.timeoutMs, 240_000);
    assert.ok(tool.outputSchema);
    const required = (tool.parameters as { required?: unknown[] } | undefined)?.required;
    assert.ok(Array.isArray(required) && required.includes('tasks'));
  });
});
