import { useEffect, useState } from 'react';
import { toast } from 'sonner';
import { configApi, statsApi, type RuntimeConfig } from '../../api';
import type { StatsInfo } from '../../types';

interface PatchContext {
  saving: boolean;
  setSaving: (value: boolean) => void;
  setCfg: (value: RuntimeConfig) => void;
  setSavedTip: (value: string | null) => void;
}

async function patchConfig(p: Parameters<typeof configApi.patch>[0], tip: string, ctx: PatchContext) {
  if (ctx.saving) return;
  ctx.setSaving(true);
  try {
    await configApi.patch(p);
    ctx.setCfg(await configApi.get());
    ctx.setSavedTip(tip);
    setTimeout(() => ctx.setSavedTip(null), 2500);
  } catch (err) {
    toast.error(`这项设置没保存上：${err instanceof Error ? err.message : String(err)}`);
  } finally {
    ctx.setSaving(false);
  }
}

export function useContextSettings(options: { pollStats?: boolean } = {}) {
  const [stats, setStats] = useState<StatsInfo | null>(null);
  const [cfg, setCfg] = useState<RuntimeConfig | null>(null);
  const [savedTip, setSavedTip] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const pollStats = options.pollStats ?? true;

  useEffect(() => {
    let alive = true;
    const loadStats = async () => {
      try {
        const next = await statsApi.get();
        if (alive) setStats(next);
      } catch {
        /* 轮询失败不打断设置页 */
      }
    };
    const loadCfg = async () => {
      try {
        const next = await configApi.get();
        if (alive) {
          setCfg(next);
          setError(null);
        }
      } catch (err) {
        if (alive) setError(err instanceof Error ? err.message : String(err));
      }
    };
    if (pollStats) void loadStats();
    void loadCfg();
    const timer = pollStats ? setInterval(loadStats, 5000) : undefined;
    return () => {
      alive = false;
      if (timer) clearInterval(timer);
    };
  }, [pollStats]);

  // E3：默认值由 kernel/config.ts 提供；60000 仅作首屏尚未返回时的兜底。
  // E1：L2 TTL 优先取后端真实生效值，其次才落到代码默认 30 分钟。
  const maxTokens = cfg?.context.maxTokens ?? stats?.context.maxTokens ?? 60000;
  const maxTurns = cfg?.agent.maxTurns ?? 30;
  const truncations = stats?.overview.truncations ?? 0;
  const l2TtlMin = cfg?.cache.l2TtlMin ?? stats?.cache.l2TtlMin ?? 30;
  const l3 = cfg?.cache.l3;
  const l3Policy = l3?.policy ?? 'auto';
  const l3LongTtl = l3?.longTtl ?? false;
  const l3Retention = l3?.retention ?? false;
  const patch = (p: Parameters<typeof configApi.patch>[0], tip: string) => patchConfig(p, tip, { saving, setSaving, setCfg, setSavedTip });

  return { stats, cfg, savedTip, saving, error, maxTokens, maxTurns, truncations, l2TtlMin, l3Policy, l3LongTtl, l3Retention, patch };
}

export type ContextSettings = ReturnType<typeof useContextSettings>;
