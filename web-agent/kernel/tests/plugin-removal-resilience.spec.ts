/**
 * kernel/tests/plugin-removal-resilience.spec.ts —— 真插件“物理移除韧性”门禁（Wave 6.6 Slice 3，宪章 2.4 判定标准机器化）
 *
 * 在隔离临时目录中实拷全部 core 插件并物理排除非基础能力插件 blackboard、academic（无反向依赖，academic 依赖 skills）
 * 以及 mcp（用于验证宿主 HTTP 503 能力不可用错误码），用真实 Kernel.loadAll 启动，断言：
 * 1) 宿主内核与其余全部自带插件正常启动，零 load 诊断；
 * 2) 被移除插件的工具与 service 未注册，其余工具仍在；
 * 3) 宿主工具解析链路 resolveTool 对缺失工具返回结构化 TOOL_NOT_FOUND 而非未捕获异常；
 * 4) 宿主真实路由 GET /api/mcp/servers 在能力缺失时返回 HTTP 503 + 结构化错误码 MCP_SERVICE_UNAVAILABLE。
 */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { Kernel } from '../index';
import { resolveTool } from '../../core/chat/agent-tool-resolve';
import { registerMcpAdminRoutes } from '../../server/routes/mcp-admin';
import type { RouteDeps } from '../../server/routes/shared';

const WEB_AGENT_ROOT = fileURLToPath(new URL('../../', import.meta.url));
const REMOVED_IDS = ['blackboard', 'academic', 'mcp'] as const;
const REMOVED_TOOLS = [
  'blackboard_put',
  'blackboard_get',
  'blackboard_list',
  'blackboard_delete',
  'blackboard_purge',
  'search_papers',
  'verify_reference',
];

interface ManifestInfo {
  id: string;
  enabled?: boolean;
}

function readManifests(): ManifestInfo[] {
  const out: ManifestInfo[] = [];
  for (const base of ['core', 'plugins']) {
    const root = join(WEB_AGENT_ROOT, base);
    for (const entry of readdirSync(root, { withFileTypes: true })) {
      if (!entry.isDirectory() || entry.name.includes('@')) continue;
      const file = join(root, entry.name, 'plugin.json');
      if (existsSync(file)) out.push(JSON.parse(readFileSync(file, 'utf8')) as ManifestInfo);
    }
  }
  return out.sort((a, b) => a.id.localeCompare(b.id));
}

/** 快照导入改写以 Kernel rootDir（paths.root）为锚点解析 kernel/、plugins/、sandbox/、contracts/ 等跨层相对引用；在隔离 rootDir 下建立只读目录联接保证锚点可解析，数据/快照全部落隔离目录。 */
const ANCHOR_LINKS = ['kernel', 'plugins', 'sandbox', 'contracts', 'node_modules'] as const;

function linkAnchorDirs(rootDir: string): void {
  for (const name of ANCHOR_LINKS) {
    const target = join(WEB_AGENT_ROOT, name);
    if (existsSync(target)) symlinkSync(target, join(rootDir, name), 'junction');
  }
}

function unlinkAnchorDirs(rootDir: string): void {
  for (const name of ANCHOR_LINKS) {
    const link = join(rootDir, name);
    if (existsSync(link)) {
      try {
        unlinkSync(link);
      } catch {
        // 非联接残留由后续 rootDir 整体清理兜底
      }
    }
  }
}

/** 把 core/ 下所有子目录与顶层辅助 .ts 文件实拷到隔离 core 目录（排除 REMOVED_IDS、快照与隐藏目录），确保源码树零写入。 */
function copyCorePluginsExcluding(targetCoreDir: string, excluded: readonly string[]): void {
  const srcRoot = join(WEB_AGENT_ROOT, 'core');
  mkdirSync(targetCoreDir, { recursive: true });
  for (const entry of readdirSync(srcRoot, { withFileTypes: true })) {
    if (entry.name.startsWith('.') || entry.name.includes('@') || excluded.includes(entry.name)) continue;
    if (!entry.isDirectory() && !entry.isFile()) continue;
    cpSync(join(srcRoot, entry.name), join(targetCoreDir, entry.name), {
      recursive: true,
      filter: (src) => !src.includes('node_modules'),
    });
  }
}

function startedToolNames(kernel: Kernel): Set<string> {
  const names = new Set<string>();
  for (const summary of kernel.plugins.list()) {
    const inst = kernel.plugins.get(summary.manifest.id) as
      | { state: string; caps?: { kind: string; tool?: { name: string } }[] }
      | undefined;
    if (!inst || inst.state !== 'started') continue;
    for (const cap of inst.caps ?? []) {
      if (cap.kind === 'tool' && cap.tool?.name) names.add(cap.tool.name);
    }
  }
  return names;
}

describe('真插件物理移除韧性门禁（Wave 6.6 Slice 3，宪章 2.4）', () => {
  let rootDir = '';
  let kernel: Kernel;
  let httpServer: Server;
  let baseUrl = '';
  const manifests = readManifests();

  before(async () => {
    rootDir = mkdtempSync(join(tmpdir(), 'mh-plugin-removal-'));
    const dataDir = join(rootDir, 'data');
    const coreDir = join(rootDir, 'core');
    linkAnchorDirs(rootDir);
    mkdirSync(dataDir, { recursive: true });
    process.env.MAHARNESS_SNAPSHOT_DIR = join(dataDir, 'plugin-snapshots');
    copyCorePluginsExcluding(coreDir, REMOVED_IDS);
    writeFileSync(join(rootDir, 'config.json'), JSON.stringify({ sandboxRoot: rootDir, browser: { enabled: false } }));
    kernel = new Kernel(
      rootDir,
      {},
      {
        dataDir,
        userPluginsDir: join(rootDir, 'plugins'),
        corePluginsDir: coreDir,
      },
    );
    await kernel.plugins.loadAll();

    const app = express();
    app.use(express.json());
    registerMcpAdminRoutes(app, { kernel } as unknown as RouteDeps);
    httpServer = createServer(app);
    await new Promise<void>((resolve) => httpServer.listen(0, '127.0.0.1', () => resolve()));
    baseUrl = `http://127.0.0.1:${(httpServer.address() as AddressInfo).port}`;
  });

  after(async () => {
    if (httpServer) await new Promise<void>((resolve) => httpServer.close(() => resolve())).catch(() => {});
    if (kernel) await kernel.stop().catch(() => {});
    if (rootDir) {
      unlinkAnchorDirs(rootDir);
      try {
        rmSync(rootDir, { recursive: true, force: true, maxRetries: 5 });
      } catch {
        // Windows 偶发句柄延迟释放不掩盖断言结果
      }
    }
  });

  it('物理隔离目录确实不含被移除插件，其它 core 插件均已拷入', () => {
    const coreDir = join(rootDir, 'core');
    for (const id of REMOVED_IDS) assert.equal(existsSync(join(coreDir, id)), false, `${id} 不应出现在隔离目录`);
    assert.ok(existsSync(join(coreDir, 'skills', 'plugin.json')), 'academic 的依赖 skills 必须保留在隔离目录');
  });

  it('宿主 Kernel 正常启动：被移除插件不存在，其余全部启用插件 started 且无 error / load 诊断', () => {
    for (const id of REMOVED_IDS) assert.equal(kernel.plugins.get(id), undefined, `${id} 不应被加载`);
    const remaining = manifests.filter((m) => m.enabled !== false && !REMOVED_IDS.includes(m.id as (typeof REMOVED_IDS)[number]));
    assert.ok(remaining.length >= 15, `剩余插件清单数量异常：${remaining.length}`);
    const failures = remaining
      .map((m) => {
        const inst = kernel.plugins.get(m.id) as { state?: string; error?: unknown } | undefined;
        return inst?.state !== 'started' || inst.error ? `${m.id}: state=${inst?.state} error=${String(inst?.error)}` : null;
      })
      .filter(Boolean);
    assert.deepEqual(failures, [], '移除非基础插件不应连带拒载其它插件');
    assert.deepEqual(
      kernel.plugins.diagnostics().filter((d) => d.kind === 'load'),
      [],
      '不应产生插件 load 失败诊断',
    );
  });

  it('被移除插件的工具与服务未注册，其余插件工具正常在册', () => {
    const toolNames = startedToolNames(kernel);
    for (const t of REMOVED_TOOLS) assert.equal(toolNames.has(t), false, `已移除插件的工具 ${t} 不应存在`);
    assert.ok(toolNames.size > 10, '移除后其余插件工具应大量保留');
    assert.equal(kernel.plugins.resolveService('service:blackboard'), undefined, 'blackboard service 不应可解析');
  });

  it('宿主调用缺失工具返回结构化 TOOL_NOT_FOUND 错误而非未捕获异常', () => {
    for (const name of ['blackboard_get', 'search_papers']) {
      const resolved = resolveTool({
        opts: { runId: 'removal-resilience' },
        tc: { id: `call-${name}`, function: { name, arguments: '{}' } },
        issuedTools: [],
        issuedAuthorizedTools: [],
        toolDefs: [],
      });
      assert.equal(resolved.tool, undefined, `${name} 不应解析出可执行工具`);
      assert.equal(resolved.error?.code, 'TOOL_NOT_FOUND');
      assert.match(resolved.error?.message ?? '', new RegExp(name));
      assert.doesNotThrow(() => JSON.stringify(resolved), '错误结果必须可安全序列化给模型与前端');
    }
  });

  it('宿主真实 HTTP 路由在能力插件被移除时返回 503 与结构化能力不可用错误码', async () => {
    const res = await fetch(`${baseUrl}/api/mcp/servers`);
    assert.equal(res.status, 503);
    const body = (await res.json()) as { code?: string; error?: string };
    assert.equal(body.code, 'MCP_SERVICE_UNAVAILABLE');
    assert.ok(typeof body.error === 'string' && body.error.length > 0);
  });
});

describe('被依赖插件物理移除时的级联缺失降级（移除 skills → academic / evolve 依赖缺失）', () => {
  let rootDir = '';
  let kernel: Kernel;
  const manifests = readManifests();
  const dependents = manifests.filter((m) => ['academic', 'evolve'].includes(m.id)).map((m) => m.id);

  before(async () => {
    rootDir = mkdtempSync(join(tmpdir(), 'mh-plugin-cascade-'));
    const dataDir = join(rootDir, 'data');
    const coreDir = join(rootDir, 'core');
    linkAnchorDirs(rootDir);
    mkdirSync(dataDir, { recursive: true });
    process.env.MAHARNESS_SNAPSHOT_DIR = join(dataDir, 'plugin-snapshots');
    copyCorePluginsExcluding(coreDir, ['skills']);
    writeFileSync(join(rootDir, 'config.json'), JSON.stringify({ sandboxRoot: rootDir, browser: { enabled: false } }));
    kernel = new Kernel(
      rootDir,
      {},
      {
        dataDir,
        userPluginsDir: join(rootDir, 'plugins'),
        corePluginsDir: coreDir,
      },
    );
    await kernel.plugins.loadAll();
  });

  after(async () => {
    if (kernel) await kernel.stop().catch(() => {});
    if (rootDir) {
      unlinkAnchorDirs(rootDir);
      try {
        rmSync(rootDir, { recursive: true, force: true, maxRetries: 5 });
      } catch {
        // Windows 偶发句柄延迟释放不掩盖断言结果
      }
    }
  });

  it('依赖方插件给出明确“缺少依赖插件: skills”诊断，而不是静默装作已启动', () => {
    for (const id of dependents) {
      const inst = kernel.plugins.get(id) as { state?: string; error?: string } | undefined;
      assert.ok(inst, `${id} 插件仍应被扫描注册以免诊断丢失`);
      assert.equal(inst.state, 'error', `${id} 因缺少 skills 应处于 error 态`);
      assert.match(inst.error ?? '', /缺少依赖插件: skills/, `${id} 依赖诊断应直接指出缺失项`);
    }
  });

  it('宿主不误报其它无关插件故障：其余启用插件全部 started 且无 load 诊断', () => {
    const remaining = manifests.filter((m) => m.enabled !== false && m.id !== 'skills' && !dependents.includes(m.id));
    assert.ok(remaining.length >= 15, `剩余插件清单数量异常：${remaining.length}`);
    const failures = remaining
      .map((m) => {
        const inst = kernel.plugins.get(m.id) as { state?: string; error?: unknown } | undefined;
        return inst?.state !== 'started' || inst.error ? `${m.id}: state=${inst?.state} error=${String(inst?.error)}` : null;
      })
      .filter(Boolean);
    assert.deepEqual(failures, [], '移除 skills 不应连带影响无关插件');
    assert.deepEqual(
      kernel.plugins.diagnostics().filter((d) => d.kind === 'load'),
      [],
      '不应产生插件 load 失败诊断',
    );
  });

  it('依赖方的工具未注册，宿主调用返回结构化 TOOL_NOT_FOUND 能力不可用错误', () => {
    const toolNames = startedToolNames(kernel);
    for (const name of ['search_papers', 'verify_reference']) {
      assert.equal(toolNames.has(name), false, `${name} 所属插件未启动，不应注册工具`);
      const resolved = resolveTool({
        opts: { runId: 'cascade-resilience' },
        tc: { id: `call-${name}`, function: { name, arguments: '{}' } },
        issuedTools: [],
        issuedAuthorizedTools: [],
        toolDefs: [],
      });
      assert.equal(resolved.tool, undefined);
      assert.equal(resolved.error?.code, 'TOOL_NOT_FOUND');
      assert.match(resolved.error?.message ?? '', new RegExp(name));
      assert.doesNotThrow(() => JSON.stringify(resolved));
    }
  });
});
