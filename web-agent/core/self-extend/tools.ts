import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { isAbsolute, join, relative, sep } from 'node:path';
import type { PluginContext, ToolContext } from '../../kernel/plugin-api';
import { adminToolDenied } from '../../kernel/core-sdk/tools';
import { reviewPluginSource, runPluginTrial, SNAPSHOT_SUFFIX } from '../../kernel/core-sdk/plugins';
import type { RuntimeState } from './runtime-state';
import { CORE_IDS, defaultSource, MAX_SOURCE_CHARS, PLUGIN_ID_RE, userPluginsDir } from './templates';

export function registerSelfExtendTools(ctx: PluginContext, runtime: Map<string, RuntimeState>): void {
  const allowedDependencies = ctx.config.get<string[]>('plugins.allowedDependencies', []);
  registerCreatePlugin(ctx, runtime, allowedDependencies);
  registerPluginStatus(ctx, runtime);
  registerEnablePlugin(ctx);
  registerDisablePlugin(ctx);
}

function resolveTarget(
  args: { id?: string; name?: string },
  tctx: ToolContext,
): { error: string } | { id: string; name: string; dir: string } {
  const id = String(args.id ?? '').trim();
  const name = String(args.name ?? '').trim() || id;
  if (!id) return { error: '缺少插件 id' };
  if (id.includes('..') || id.includes('/') || id.includes('\\')) return { error: '插件 id 非法：不允许路径穿越（含 ..、/、\\）' };
  if (!PLUGIN_ID_RE.test(id)) return { error: '插件 id 需为小写字母/数字/连字符且不超过 32 字符，如 demo-clock' };
  if (CORE_IDS.has(id)) return { error: `id 与内置插件冲突: ${id}（core/ 目录内插件均不可覆盖）` };
  const dir = join(userPluginsDir, id);
  const rel = relative(tctx.sandboxRoot, dir);
  if (isAbsolute(rel) || rel === '..' || rel.startsWith(`..${sep}`)) return { error: '插件目录不在沙箱根目录内，已拒绝写入' };
  if (existsSync(dir)) return { error: `插件已存在: plugins/${id}（直接编辑其文件即可修改，勿重复创建）` };
  return { id, name, dir };
}

function prepareSource(args: { source?: string }, id: string, name: string): { error: string } | { source: string } {
  const source = typeof args.source === 'string' && args.source.trim() ? args.source : defaultSource(id, name);
  if (source.length > MAX_SOURCE_CHARS) {
    return { error: `插件源码过大（${source.length} > ${MAX_SOURCE_CHARS} 字符），请拆分到多个文件或在插件目录内维护` };
  }
  const missing = ['onLoad', 'ctx.register', 'handler'].filter((hint) => !source.includes(hint));
  if (missing.length) {
    return {
      error: `源码不符合插件契约（缺少: ${missing.join(', ')}）。正确契约：默认导出 { id, name, version, onLoad(ctx) }；onLoad 中用 ctx.register({ kind: 'tool', tool: { name, description, parameters, handler } }) 注册工具；handler(args, tctx) 返回 { ok: true, data } 或 { ok: false, error }；类型定义用 import type { Plugin } from '../../kernel/plugin-api'。若不传 source，create_plugin 会生成正确的示例骨架。`,
    };
  }
  return { source };
}

function permissionsOf(capabilities: { kind: string; name: string }[]): Record<string, string[]> {
  const permissions: Record<string, string[]> = {};
  for (const cap of capabilities) {
    const list = permissions[cap.kind] ?? [];
    permissions[cap.kind] = list;
    list.push(cap.name);
  }
  return permissions;
}

function writePlugin(
  dir: string,
  id: string,
  name: string,
  permissions: Record<string, string[]>,
  dependencies: string[],
  source: string,
): void {
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    join(dir, 'plugin.json'),
    JSON.stringify(
      {
        id,
        name,
        version: '0.1.0',
        entry: 'index.ts',
        enabled: false,
        apiVersion: 3,
        permissions: { capabilities: permissions, dependencies },
      },
      null,
      2,
    ),
    'utf8',
  );
  writeFileSync(join(dir, 'index.ts'), source, 'utf8');
}

async function waitForPlugin(runtime: Map<string, RuntimeState>, id: string, name: string) {
  const deadline = Date.now() + 3000;
  while (Date.now() < deadline) {
    const st = runtime.get(id);
    if (st && (st.state === 'started' || st.state === 'error' || st.state === 'stopped')) {
      if (st.state === 'started' && st.caps.length === 0) {
        return {
          ok: false,
          data: {
            id,
            name,
            written: ['plugin.json', 'index.ts'],
            state: st.state,
            caps: st.caps,
            error: '插件已加载但未注册任何能力',
            note: '检查 index.ts：必须用 onLoad(ctx) + ctx.register({ kind: "tool", tool: { name, description, parameters, handler } }) 注册；读取 plugins/<id>/index.ts 修正后保存会自动重载。',
          },
        };
      }
      return {
        ok: st.state === 'started',
        data: {
          id,
          name,
          written: ['plugin.json', 'index.ts'],
          state: st.state,
          caps: st.caps,
          error: st.error,
          note:
            st.state === 'started'
              ? '插件已加载，注册的能力在下一轮对话生效'
              : '插件加载失败：读取 plugins/<id>/ 下文件，按错误信息修复后保存会自动重载；审查通过后用 enable_plugin 试运行',
        },
      };
    }
    await new Promise((r) => setTimeout(r, 150));
  }
  return {
    ok: true,
    data: {
      id,
      name,
      written: ['plugin.json', 'index.ts'],
      state: 'pending',
      note: '已写入 plugins/ 目录并保持停用，完成审查后用 enable_plugin 进入隔离试运行。',
    },
  };
}

function createPluginHandler(runtime: Map<string, RuntimeState>, allowedDependencies: string[]) {
  return async (args: { id?: string; name?: string; source?: string }, tctx: ToolContext) => {
    const denied = adminToolDenied(tctx, '创建或更新全局插件');
    if (denied) return { ok: false, error: denied };
    const target = resolveTarget(args, tctx);
    if ('error' in target) return { ok: false, error: target.error };
    const prepared = prepareSource(args, target.id, target.name);
    if ('error' in prepared) return { ok: false, error: prepared.error };
    const review = reviewPluginSource(prepared.source, undefined, { allowedDependencies });
    if (!review.ok) {
      return {
        ok: false,
        error: `源码未通过静态安全审查：${review.issues.map((issue) => issue.message).join('；')}`,
        data: { id: target.id, capabilities: review.capabilities, issues: review.issues, highRisk: review.highRisk },
      };
    }
    const permissions = permissionsOf(review.capabilities);
    const manifest = {
      id: target.id,
      name: target.name,
      version: '0.1.0',
      entry: 'index.ts',
      apiVersion: 3,
      permissions: { capabilities: permissions, dependencies: review.dependencies },
    };
    const trial = await runPluginTrial({ id: target.id, manifest, source: prepared.source });
    if (!trial.ok) {
      return {
        ok: false,
        error: `插件未通过隔离试运行: ${trial.error ?? `状态 ${trial.state ?? 'unknown'}`}`,
        data: { id: target.id, state: trial.state, caps: trial.caps, error: trial.error },
      };
    }
    writePlugin(target.dir, target.id, target.name, permissions, review.dependencies, prepared.source);
    return await waitForPlugin(runtime, target.id, target.name);
  };
}

function registerCreatePlugin(ctx: PluginContext, runtime: Map<string, RuntimeState>, allowedDependencies: string[]): void {
  ctx.register({
    kind: 'tool',
    tool: {
      version: '2.0.0',
      permissions: ['workspace.read', 'workspace.write'],
      name: 'create_plugin',
      risk: 'high',
      costHint: 'medium',
      sideEffect: 'write',
      outputSchema: {
        type: 'object',
        required: ['id', 'name', 'written', 'state'],
        properties: {
          id: { type: 'string' },
          name: { type: 'string' },
          written: { type: 'array' },
          state: { type: 'string' },
          caps: { type: 'array' },
          error: { type: 'string' },
          note: { type: 'string' },
        },
      },
      approval: true,
      limits: '写入 plugins/ 并热加载代码',
      description:
        '创建自我扩展插件：生成 plugin.json 与 index.ts 写入 plugins/ 现场目录，等待热加载后回传状态；失败时回传错误信息供修复。',
      parameters: {
        type: 'object',
        properties: {
          id: { type: 'string', description: '插件 id：小写字母/数字/连字符，如 demo-clock' },
          name: { type: 'string', description: '插件显示名，如 时钟工具' },
          source: {
            type: 'string',
            description:
              'index.ts 完整源码（可选；不传则生成正确的示例骨架）。契约：默认导出 { id, name, version, onLoad(ctx) }，onLoad 中用 ctx.register({ kind: "tool", tool: { name, description, parameters, handler } }) 注册；handler(args, tctx) 返回 { ok, data } 或 { ok, error }；类型 import type { Plugin } from "../../kernel/plugin-api"',
          },
        },
        required: ['id'],
      },
      handler: createPluginHandler(runtime, allowedDependencies),
    },
  });
}

function registerPluginStatus(ctx: PluginContext, runtime: Map<string, RuntimeState>): void {
  ctx.register({
    kind: 'tool',
    tool: {
      version: '2.0.0',
      permissions: ['workspace.read'],
      name: 'plugin_status',
      risk: 'low',
      costHint: 'low',
      sideEffect: 'read',
      outputSchema: {
        type: 'object',
        required: ['dir', 'count', 'plugins'],
        properties: { dir: { type: 'string' }, count: { type: 'integer' }, plugins: { type: 'array' } },
      },
      output: '{plugins: [{id, name, version, state, active, caps, error}]}；active=true 表示能力已在上下文可用',
      description:
        '查看 plugins/ 现场插件的状态。state 为机器态（started=运行中/loaded=已注册未激活/lazy=惰性声明/stopped=已停用/error=失败），active 为语义判断（是否已进入上下文）：active=false 的插件需要 enable_plugin 激活后才能使用其能力。',
      parameters: { type: 'object', properties: {} },
      async handler() {
        const plugins: { id: string; name: string; version: string; state: string; active: boolean; caps: string[]; error?: string }[] = [];
        if (existsSync(userPluginsDir)) {
          for (const e of readdirSync(userPluginsDir, { withFileTypes: true })) {
            if (!e.isDirectory() || SNAPSHOT_SUFFIX.test(e.name)) continue;
            const manifestPath = join(userPluginsDir, e.name, 'plugin.json');
            if (!existsSync(manifestPath)) continue;
            let manifest: Record<string, unknown> = {};
            try {
              manifest = JSON.parse(readFileSync(manifestPath, 'utf-8'));
            } catch {
              /* 清单损坏按目录名兜底 */
            }
            const id = String(manifest.id ?? e.name);
            const rt = runtime.get(id);
            plugins.push({
              id,
              name: String(manifest.name ?? id),
              version: String(manifest.version ?? ''),
              state: rt?.state ?? 'pending(未加载)',
              active: rt?.state === 'started',
              caps: rt?.caps ?? [],
              error: rt?.error,
            });
          }
        }
        plugins.sort((a, b) => a.id.localeCompare(b.id));
        return { ok: true, data: { dir: 'plugins/', count: plugins.length, plugins } };
      },
    },
  });
}

function registerEnablePlugin(ctx: PluginContext): void {
  ctx.register({
    kind: 'tool',
    tool: {
      version: '2.0.0',
      permissions: ['workspace.read', 'workspace.write'],
      name: 'enable_plugin',
      risk: 'medium',
      costHint: 'low',
      sideEffect: 'write',
      outputSchema: { type: 'object', required: ['id', 'state'], properties: { id: { type: 'string' }, state: { type: 'string' } } },
      approval: true,
      description:
        '激活一个插件（加载其能力进入上下文）。用于 lazy 声明或已停用的插件——插件状态用 plugin_status 查看；激活后其工具/规则立即对后续对话生效。',
      parameters: {
        type: 'object',
        properties: { id: { type: 'string', description: '插件 id（plugin_status 可查）' } },
        required: ['id'],
      },
      async handler(args: { id?: string }, tctx: ToolContext) {
        const denied = adminToolDenied(tctx, '启用插件');
        if (denied) return { ok: false, error: denied };
        const id = String(args.id ?? '').trim();
        if (!id) return { ok: false, error: '缺少插件 id' };
        const inst = ctx.kernel.plugins.list().find((p) => p.manifest.id === id);
        if (!inst) return { ok: false, error: `插件不存在: ${id}（plugin_status 查看）` };
        try {
          await ctx.kernel.plugins.enable(id);
        } catch (err) {
          return { ok: false, error: `激活失败: ${err instanceof Error ? err.message : String(err)}` };
        }
        return { ok: true, data: { id, state: ctx.kernel.plugins.list().find((p) => p.manifest.id === id)?.state } };
      },
    },
  });
}

function registerDisablePlugin(ctx: PluginContext): void {
  ctx.register({
    kind: 'tool',
    tool: {
      version: '2.0.0',
      permissions: ['workspace.read', 'workspace.write'],
      name: 'disable_plugin',
      risk: 'medium',
      costHint: 'low',
      sideEffect: 'write',
      outputSchema: { type: 'object', required: ['id', 'state'], properties: { id: { type: 'string' }, state: { type: 'string' } } },
      approval: true,
      description:
        '停用一个插件（卸载其能力与规则，能力从上下文消失）。用于不再需要的插件——停用后其工具不再可用；可随时 enable_plugin 重新激活。',
      parameters: {
        type: 'object',
        properties: { id: { type: 'string', description: '插件 id（plugin_status 可查）' } },
        required: ['id'],
      },
      async handler(args: { id?: string }, tctx: ToolContext) {
        const denied = adminToolDenied(tctx, '停用插件');
        if (denied) return { ok: false, error: denied };
        const id = String(args.id ?? '').trim();
        if (!id) return { ok: false, error: '缺少插件 id' };
        const inst = ctx.kernel.plugins.list().find((p) => p.manifest.id === id);
        if (!inst) return { ok: false, error: `插件不存在: ${id}（plugin_status 查看）` };
        try {
          await ctx.kernel.plugins.disable(id);
        } catch (err) {
          return { ok: false, error: `停用失败: ${err instanceof Error ? err.message : String(err)}` };
        }
        return { ok: true, data: { id, state: ctx.kernel.plugins.list().find((p) => p.manifest.id === id)?.state } };
      },
    },
  });
}
