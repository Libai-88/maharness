import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Kernel } from '../../../kernel/index';
import type { ToolContext } from '../../../kernel/types';

const MCP_TOOLS = [
  'mcp_status',
  'mcp_resources_list',
  'mcp_resource_read',
  'mcp_prompts_list',
  'mcp_prompt_get',
  'mcp_reconnect',
  'mcp_oauth_login',
  'mcp_oauth_complete',
  'mcp_oauth_status',
  'mcp_oauth_logout',
  'mcp_registry_search',
  'mcp_registry_install',
];

describe('MCP 插件生命周期', () => {
  test('加载注册 12 个工具与 persona，重载后无残留', async (t) => {
    const root = mkdtempSync(join(tmpdir(), 'mh-mcp-lifecycle-'));
    const userPluginsDir = join(root, 'plugins');
    mkdirSync(userPluginsDir, { recursive: true });
    writeFileSync(join(root, 'config.json'), JSON.stringify({ mcp: { servers: {} } }));
    const webAgentRoot = fileURLToPath(new URL('../../..', import.meta.url));
    const kernel = new Kernel(
      root,
      {},
      {
        dataDir: join(root, 'data'),
        userPluginsDir,
        corePluginsDir: join(webAgentRoot, 'core'),
      },
    );
    t.after(async () => {
      try {
        await kernel.stop();
      } catch {
        /* 已停止 */
      }
      try {
        rmSync(root, { recursive: true, force: true });
      } catch {
        /* Windows 句柄迟释放 */
      }
    });

    await kernel.plugins.loadAll();
    assert.equal(kernel.plugins.get('mcp')?.state, 'started');

    const names = () =>
      kernel.plugins
        .capabilities('tool')
        .map((cap) => cap.tool.name)
        .filter((name) => name.startsWith('mcp_'));
    assert.deepEqual(names(), MCP_TOOLS);

    const personas = kernel.plugins.capabilities('persona').filter((cap) => cap.persona.id === 'mcp-rules');
    assert.equal(personas.length, 1);
    assert.equal(personas[0]?.persona.priority, 5);

    const status = kernel.plugins.capabilities('tool').find((cap) => cap.tool.name === 'mcp_status')?.tool;
    assert.ok(status);
    const result = (await status.handler({}, {
      turn: 0,
      sandboxRoot: root,
      cache: kernel.cache,
      trace: kernel.trace,
    } as ToolContext)) as { ok: boolean; data?: { count: number; servers: unknown[] } };
    assert.equal(result.ok, true);
    assert.deepEqual(result.data, { count: 0, servers: [] });

    const reconnect = kernel.plugins.capabilities('tool').find((cap) => cap.tool.name === 'mcp_reconnect')?.tool;
    assert.ok(reconnect);
    const denied = (await reconnect.handler({}, { principal: { role: 'readonly' } } as ToolContext)) as {
      ok: boolean;
      error?: string;
    };
    assert.equal(denied.ok, false);
    assert.match(denied.error ?? '', /需要 admin 权限/);

    await kernel.plugins.reload('mcp');
    assert.equal(kernel.plugins.get('mcp')?.state, 'started');
    assert.deepEqual(names(), MCP_TOOLS);
    assert.equal(kernel.plugins.capabilities('persona').filter((cap) => cap.persona.id === 'mcp-rules').length, 1);
  });
});
