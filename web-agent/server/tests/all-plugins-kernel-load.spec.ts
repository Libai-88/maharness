/**
 * server/tests/all-plugins-kernel-load.spec.ts —— 全自带插件真实 Kernel.loadAll 加载门禁（Wave 6.0 Slice 2）
 *
 * 背景：Wave A/C/D 中 document 插件因新增工具未写入 plugin.json 的 permissions.capabilities.tool，
 * 在 mock ctx 单测全绿的情况下被真实 Kernel 权限门禁拒载，潜伏三波。同类问题也可能发生在 core/* 或 plugins/*。
 * 本门禁遍历仓库全部自带 plugin.json，用真实 Kernel 在隔离临时数据目录中加载（快照落 data/plugin-snapshots），
 * 断言零权限/契约拒载、工具注册与权限白名单及 capabilityIndex 一致、源码树零快照残留，并含越权插件阳性对照。
 */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Kernel } from '../../kernel';

const WEB_AGENT_ROOT = fileURLToPath(new URL('../../', import.meta.url));

interface ToolManifest {
  id: string;
  enabled?: boolean;
  permissions?: { capabilities?: { tool?: string[] } };
  capabilityIndex?: { tools?: string[] }[];
}

function collectBuiltinManifests(): ToolManifest[] {
  const out: ToolManifest[] = [];
  for (const base of ['core', 'plugins']) {
    const root = join(WEB_AGENT_ROOT, base);
    for (const entry of readdirSync(root, { withFileTypes: true })) {
      if (!entry.isDirectory() || entry.name.includes('@')) continue;
      const file = join(root, entry.name, 'plugin.json');
      if (!existsSync(file)) continue;
      out.push(JSON.parse(readFileSync(file, 'utf8')) as ToolManifest);
    }
  }
  return out.sort((a, b) => a.id.localeCompare(b.id));
}

function allowedOf(m: ToolManifest): string[] {
  return m.permissions?.capabilities?.tool ?? [];
}

function isToolAllowed(name: string, allowed: string[]): boolean {
  return allowed.includes('*') || allowed.includes(name);
}

/** 隔离临时环境：用户插件从仓库 plugins/ 复制（验证跨目录快照 import 改写），不读写真实数据目录。 */
function createIsolatedKernel(browserEnabled = false): { rootDir: string; dataDir: string; kernel: Kernel } {
  const rootDir = mkdtempSync(join(tmpdir(), 'mh-all-plugins-'));
  const dataDir = join(rootDir, 'data');
  process.env.MAHARNESS_SNAPSHOT_DIR = join(dataDir, 'plugin-snapshots');
  // userPluginsDir 指向真实 plugins/ 以保持跨插件相对引用源深度；快照写入隔离 dataDir，跑后断言源码目录零快照。
  const userPluginsDir = join(WEB_AGENT_ROOT, 'plugins');
  mkdirSync(dataDir, { recursive: true });
  writeFileSync(join(rootDir, 'config.json'), JSON.stringify({ sandboxRoot: rootDir, browser: { enabled: browserEnabled } }));
  const kernel = new Kernel(rootDir, {}, { dataDir, userPluginsDir, corePluginsDir: join(WEB_AGENT_ROOT, 'core') });
  return { rootDir, dataDir, kernel };
}

describe('全自带插件真实 Kernel 加载门禁（Wave 6.0 Slice 2）', () => {
  const manifests = collectBuiltinManifests();
  let rootDir = '';
  let dataDir = '';
  let kernel: Kernel;

  before(async () => {
    ({ rootDir, dataDir, kernel } = createIsolatedKernel(false));
    await kernel.plugins.loadAll();
  });

  after(async () => {
    if (kernel) await kernel.stop().catch(() => {});
    if (rootDir) {
      try {
        rmSync(rootDir, { recursive: true, force: true, maxRetries: 5 });
      } catch {
        // Windows 偶发句柄延迟释放不掩盖断言结果
      }
    }
  });

  it('清单完整覆盖 core/* 与 plugins/* 且 manifest id 无重复', () => {
    const ids = manifests.map((m) => m.id);
    assert.ok(ids.length >= 23, `至少应发现 23 个自带插件，实际 ${ids.length}`);
    assert.equal(new Set(ids).size, ids.length, '自带插件 manifest id 不得重复');
  });

  it('全部自带插件在真实 Kernel 中启动成功：零权限拒载、零契约错误', () => {
    const failures = manifests
      .filter((m) => m.enabled !== false)
      .map((m) => {
        const inst = kernel.plugins.get(m.id) as { state?: string; error?: unknown } | undefined;
        return inst?.state !== 'started' || inst.error
          ? { id: m.id, state: inst?.state, error: String(inst?.error ?? '未找到实例') }
          : null;
      })
      .filter(Boolean);
    assert.deepEqual(failures, [], '存在未能在真实 Kernel 中启动的自带插件（常见根因：工具未写入 permissions.capabilities.tool）');
    const loadDiags = kernel.plugins.diagnostics().filter((d) => d.kind === 'load');
    assert.deepEqual(loadDiags, [], '存在插件加载诊断（load kind）');
  });

  it('实际注册工具全部落入权限白名单，capabilityIndex 不引用未授权工具', () => {
    const problems: string[] = [];
    for (const m of manifests) {
      const inst = kernel.plugins.get(m.id) as { caps?: { kind: string; tool?: { name: string } }[] } | undefined;
      const tools = (inst?.caps ?? []).filter((c) => c.kind === 'tool').map((c) => c.tool?.name ?? '');
      const allowed = allowedOf(m);
      if ((tools.length > 0 || m.permissions !== undefined) && !Array.isArray(m.permissions?.capabilities?.tool)) {
        problems.push(`${m.id}: 未显式声明 permissions.capabilities.tool 数组`);
      }
      for (const t of tools) {
        if (!t || !isToolAllowed(t, allowed)) problems.push(`${m.id}: 工具 ${t} 未在 plugin.json 白名单授权`);
      }
      if (new Set(tools).size !== tools.length) problems.push(`${m.id}: 注册了重复工具名`);
      for (const group of m.capabilityIndex ?? []) {
        for (const t of group.tools ?? []) {
          if (!isToolAllowed(t, allowed)) problems.push(`${m.id}: capabilityIndex 索引了未授权工具 ${t}`);
        }
      }
    }
    assert.deepEqual(problems, []);
  });

  it('核心工具无静默漏注册：document/todo/tools-fs 声明工具与实际注册工具完全一致', () => {
    for (const id of ['document', 'todo', 'tools-fs']) {
      const m = manifests.find((x) => x.id === id);
      assert.ok(m, `缺少 ${id} manifest`);
      const inst = kernel.plugins.get(id) as { caps?: { kind: string; tool?: { name: string } }[] } | undefined;
      const actual = (inst?.caps ?? [])
        .filter((c) => c.kind === 'tool')
        .map((c) => c.tool?.name ?? '')
        .sort();
      assert.deepEqual(actual, [...allowedOf(m)].sort(), `${id} 实际注册工具与 plugin.json 声明不一致`);
    }
  });

  it('快照全部落在专属快照根（MAHARNESS_SNAPSHOT_DIR=dataDir/plugin-snapshots，含 node_modules 联接），源码树零快照残留', () => {
    const snapRoot = join(dataDir, 'plugin-snapshots');
    for (const m of manifests) {
      if (m.enabled === false) continue;
      const snaps = readdirSync(snapRoot).filter((n) => n.startsWith(`${m.id}@`));
      assert.equal(snaps.length, 1, `${m.id} 在数据快照根下应恰有 1 个快照`);
    }
    assert.ok(existsSync(join(snapRoot, 'node_modules')), '数据快照根应提供 node_modules 联接以解析第三方依赖');
    for (const base of ['core', 'plugins']) {
      const names = readdirSync(join(WEB_AGENT_ROOT, base)).filter((n) => n.includes('@'));
      assert.deepEqual(names, [], `源码目录 ${base}/ 不得残留快照目录`);
    }
  });

  it('阳性对照：故意漏登权限的插件在真实 loadAll 下必被拒载，合规插件不受影响', async () => {
    const root = mkdtempSync(join(tmpdir(), 'mh-positive-load-'));
    const mkPlugin = (id: string, allowed: string[], tools: string[]) => {
      const dir = join(root, 'user-plugins', id);
      mkdirSync(dir, { recursive: true });
      writeFileSync(
        join(dir, 'plugin.json'),
        JSON.stringify({
          id,
          name: id,
          version: '1.0.0',
          apiVersion: 2,
          entry: 'index.ts',
          compatibility: { api: { min: '2.0.0', max: '2.0.0' } },
          permissions: { capabilities: { tool: allowed } },
        }),
      );
      const defs = tools
        .map(
          (t) =>
            `ctx.register({ kind: 'tool', tool: { name: '${t}', version: '1.0.0', description: 'probe', parameters: { type: 'object' }, outputSchema: { type: 'object' }, sideEffect: 'read', permissions: [], handler: async () => ({ ok: true }) } });`,
        )
        .join('\n');
      writeFileSync(join(dir, 'index.ts'), `export default { id: '${id}', version: '1.0.0', onLoad(ctx) {\n${defs}\n} };\n`);
    };
    mkPlugin('mh-leaky-fixture', ['mh_good_one'], ['mh_good_one', 'mh_rogue_one']);
    mkPlugin('mh-clean-fixture', ['mh_good_two'], ['mh_good_two']);
    const k = new Kernel(
      join(root, 'kernel-root'),
      {},
      { dataDir: join(root, 'data'), userPluginsDir: join(root, 'user-plugins'), corePluginsDir: join(root, 'empty-core') },
    );
    try {
      await k.plugins.loadAll();
      assert.notEqual(k.plugins.get('mh-leaky-fixture')?.state, 'started', '漏登权限工具必须触发拒载（全量门禁据此必红）');
      assert.equal(k.plugins.get('mh-clean-fixture')?.state, 'started', '相邻合规插件不应受牵连');
      const messages = k.plugins
        .diagnostics()
        .map((d) => String(d.message))
        .join('\n');
      assert.ok(messages.includes('未获准注册 capability'), `诊断应明确指出越权 capability，实际：${messages}`);
    } finally {
      await k.stop().catch(() => {});
      rmSync(root, { recursive: true, force: true, maxRetries: 5 });
    }
  });

  it('开启 browser.enabled=true 后，browser 声明的 23 个工具全部真实注册且精确匹配白名单', async () => {
    const env = createIsolatedKernel(true);
    try {
      await env.kernel.plugins.loadAll();
      const m = manifests.find((x) => x.id === 'browser');
      assert.ok(m, '缺少 browser manifest');
      const inst = env.kernel.plugins.get('browser') as { state?: string; caps?: { kind: string; tool?: { name: string } }[] } | undefined;
      assert.equal(inst?.state, 'started');
      const actual = (inst?.caps ?? [])
        .filter((c) => c.kind === 'tool')
        .map((c) => c.tool?.name ?? '')
        .sort();
      assert.deepEqual(actual, [...allowedOf(m)].sort());
    } finally {
      await env.kernel.stop().catch(() => {});
      rmSync(env.rootDir, { recursive: true, force: true, maxRetries: 5 });
    }
  });
});
