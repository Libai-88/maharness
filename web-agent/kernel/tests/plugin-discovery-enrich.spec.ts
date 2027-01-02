/** 插件模块适配：插件注册工具时自动补齐来源/能力索引/关键词 discovery（仅发现提示，不扩权限）。 */
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { Kernel } from '../index';

test('v3 插件能力索引自动映射到工具 discovery，search 可凭业务别名命中', async () => {
  const root = mkdtempSync(join(tmpdir(), 'mh-plugin-enrich-'));
  const dataDir = join(root, 'data');
  const userPluginsDir = join(root, 'plugins');
  const pdir = join(userPluginsDir, 'enrich');
  mkdirSync(pdir, { recursive: true });
  writeFileSync(
    join(pdir, 'plugin.json'),
    JSON.stringify({
      apiVersion: 3,
      id: 'enrich',
      name: 'Enrich',
      version: '1.0.0',
      entry: 'index.ts',
      permissions: { capabilities: { tool: ['warehouse_stock'] } },
      capabilityIndex: [
        {
          id: 'warehouse.stock',
          name: '查询库存',
          description: '按物料编码查询仓库可用库存',
          tools: ['warehouse_stock'],
          aliases: ['查看库存', 'inventory check'],
        },
      ],
    }),
  );
  writeFileSync(
    join(pdir, 'index.ts'),
    "export default { id: 'enrich', name: 'Enrich', version: '1.0.0', onLoad(ctx) { ctx.register({ kind: 'tool', tool: { version: '2.0.0', permissions: [], sideEffect: 'read', risk: 'low', name: 'warehouse_stock', description: 'Query stock', parameters: { type: 'object', properties: { sku: { type: 'string' } }, required: ['sku'] }, outputSchema: { type: 'object' }, handler: async () => ({ ok: true, data: {} }) } }); } };",
  );
  const kernel = new Kernel(root, {}, { dataDir, userPluginsDir });
  try {
    await kernel.plugins.loadAll();
    const inst = kernel.plugins.get('enrich') as unknown as {
      state: string;
      caps: Array<{ kind: string; tool?: { discovery?: Record<string, unknown> } }>;
    };
    assert.equal(inst?.state, 'started');
    const toolCap = inst.caps.find((cap) => cap.kind === 'tool');
    assert.ok(toolCap?.tool?.discovery);
    assert.equal(toolCap.tool.discovery?.pluginId, 'enrich');
    assert.equal(toolCap.tool.discovery?.pluginVersion, '1.0.0');
    assert.deepEqual(toolCap.tool.discovery?.keywords, ['查询库存', '查看库存', 'inventory check']);
    assert.equal(((toolCap.tool.discovery?.capabilities as unknown[] | undefined) ?? []).length, 1);
  } finally {
    await kernel.stop().catch(() => undefined);
    rmSync(root, { recursive: true, force: true });
  }
});
