import type { PluginContext } from '../../kernel/plugin-api';

export interface RuntimeState {
  state: string;
  caps: string[];
  error?: string;
}

/** 通过总线事件跟踪插件加载状态（纯插件方案，不触碰内核）。 */
export function trackPluginRuntime(ctx: PluginContext): Map<string, RuntimeState> {
  const runtime = new Map<string, RuntimeState>();
  ctx.on('plugin.registered', (e) => {
    const d = e.data as { id: string };
    if (d?.id) runtime.set(d.id, { state: 'registered', caps: [] });
  });
  ctx.on('plugin.loaded', (e) => {
    const d = e.data as { id: string; caps?: string[] };
    if (!d?.id) return;
    const s = runtime.get(d.id) ?? { state: '', caps: [] };
    s.state = 'loaded';
    s.caps = d.caps ?? [];
    runtime.set(d.id, s);
  });
  ctx.on('plugin.started', (e) => {
    const d = e.data as { id: string };
    if (!d?.id) return;
    const s = runtime.get(d.id) ?? { state: '', caps: [] };
    s.state = 'started';
    runtime.set(d.id, s);
  });
  ctx.on('plugin.stopped', (e) => {
    const d = e.data as { id: string };
    if (!d?.id) return;
    const s = runtime.get(d.id) ?? { state: '', caps: [] };
    s.state = 'stopped';
    runtime.set(d.id, s);
  });
  ctx.on('plugin.error', (e) => {
    const d = e.data as { id?: string; dir?: string; error?: string };
    const id = d?.id ?? d?.dir;
    if (!id) return;
    const s = runtime.get(id) ?? { state: '', caps: [] };
    s.state = 'error';
    s.error = String(d.error ?? '未知错误');
    runtime.set(id, s);
  });
  ctx.on('plugin.unloaded', (e) => {
    const d = e.data as { id: string };
    if (d?.id) runtime.delete(d.id);
  });
  return runtime;
}
