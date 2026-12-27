import { useCallback, useEffect, useState } from 'react';
import { RotateCw } from 'lucide-react';
import { toast } from 'sonner';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Field, FieldLabel } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { observabilityApi } from '../../observability-api';
import type { PluginOpsView } from '../../observability-types';
import { Notice } from '../settings-common';

type Policy = PluginOpsView['policy'];

function PolicyEditor({ policy, setPolicy, onSave }: { policy: Policy; setPolicy: (p: Policy) => void; onSave: () => void }) {
  return (
    <>
      <div className="grid gap-3 sm:grid-cols-3">
        <Field>
          <FieldLabel htmlFor="plugin-max-restarts">窗口内最大自动重启次数</FieldLabel>
          <Input
            id="plugin-max-restarts"
            value={policy.maxRestarts}
            onChange={(e) => setPolicy({ ...policy, maxRestarts: Number(e.target.value) || 0 })}
          />
        </Field>
        <Field>
          <FieldLabel htmlFor="plugin-backoff">基础退避毫秒数</FieldLabel>
          <Input
            id="plugin-backoff"
            value={policy.backoffMs}
            onChange={(e) => setPolicy({ ...policy, backoffMs: Number(e.target.value) || 0 })}
          />
        </Field>
        <div className="flex items-end">
          <Button
            type="button"
            size="sm"
            variant={policy.autoRestart ? 'default' : 'outline'}
            aria-pressed={policy.autoRestart}
            onClick={() => setPolicy({ ...policy, autoRestart: !policy.autoRestart })}
          >
            {policy.autoRestart ? '自动拉起已开启' : '自动拉起已关闭'}
          </Button>
        </div>
      </div>
      <div>
        <Button type="button" size="sm" variant="outline" onClick={onSave}>
          保存重启策略
        </Button>
      </div>
    </>
  );
}

function PluginRow({
  item,
  busy,
  onAct,
}: {
  item: PluginOpsView['plugins'][number];
  busy: boolean;
  onAct: (id: string, mode: 'restart' | 'resume') => void;
}) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-border/60 p-3 text-xs">
      <div>
        <p className="font-medium">
          {item.name} <span className="font-mono text-muted-foreground">({item.pluginId})</span>
        </p>
        <p className="mt-1 text-muted-foreground">
          状态 {item.state} · RSS {item.process ? `${(item.process.rssBytes / 1024 / 1024).toFixed(1)} MB` : '—'} · 工具错误率{' '}
          {item.toolErrorRatePct}% · 窗口重启 {item.restartsInWindow}
        </p>
      </div>
      <div className="flex items-center gap-2">
        {item.circuitOpen ? <Badge variant="destructive">熔断中</Badge> : <Badge variant="outline">正常监督</Badge>}
        {item.circuitOpen ? (
          <Button type="button" size="sm" variant="secondary" disabled={busy} onClick={() => onAct(item.pluginId, 'resume')}>
            恢复插件
          </Button>
        ) : (
          <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => onAct(item.pluginId, 'restart')}>
            <RotateCw className="mr-1 h-3 w-3" />
            重启
          </Button>
        )}
      </div>
    </div>
  );
}

const DEFAULT_POLICY: Policy = { autoRestart: true, maxRestarts: 3, windowMs: 60_000, backoffMs: 2000, autoDisableOnCrashLoop: true };

async function savePluginPolicyInput(policy: Policy, setPolicy: (p: Policy) => void) {
  try {
    const clean: Policy = { ...policy, maxRestarts: Math.max(0, policy.maxRestarts), backoffMs: Math.max(200, policy.backoffMs) };
    setPolicy((await observabilityApi.savePluginPolicy(clean)).policy);
    toast.success('插件自动重启与熔断策略已保存');
  } catch (err) {
    toast.error(err instanceof Error ? err.message : String(err));
  }
}

async function runPluginAction(id: string, mode: 'restart' | 'resume', setBusy: (v: string | null) => void, load: () => Promise<void>) {
  setBusy(`${mode}:${id}`);
  try {
    await observabilityApi.restartPlugin(id, mode);
    toast.success(mode === 'resume' ? `已恢复并重新拉起插件「${id}」` : `已重启插件「${id}」并复位熔断`);
    await load();
  } catch (err) {
    toast.error(err instanceof Error ? err.message : String(err));
  } finally {
    setBusy(null);
  }
}

export default function PluginOpsCard({ refreshToken }: { refreshToken: number }) {
  const [data, setData] = useState<PluginOpsView | null>(null);
  const [policy, setPolicy] = useState<Policy>(DEFAULT_POLICY);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const res = await observabilityApi.pluginOps();
      setData(res);
      setPolicy(res.policy);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }, []);
  useEffect(() => {
    void load();
  }, [load, refreshToken]);

  const savePolicy = () => void savePluginPolicyInput(policy, setPolicy);
  const act = (id: string, mode: 'restart' | 'resume') => void runPluginAction(id, mode, setBusy, load);

  return (
    <Card className="settings-card" data-testid="plugin-ops-card">
      <CardHeader>
        <CardTitle>插件子进程监督与重启策略</CardTitle>
        <CardDescription>
          对标 systemd RestartSec/StartLimitBurst 与 Supervisor：崩溃指数退避自动拉起、窗口预算熔断与 RSS/工具错误率监控。
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        {error ? <Notice ok={false}>插件运维面板读取失败：{error}</Notice> : null}
        <PolicyEditor policy={policy} setPolicy={setPolicy} onSave={() => void savePolicy()} />
        <div className="flex flex-col gap-2">
          {(data?.plugins ?? []).map((p) => (
            <PluginRow key={p.pluginId} item={p} busy={busy !== null} onAct={(id, mode) => void act(id, mode)} />
          ))}
          {!data?.plugins.length ? <p className="text-xs text-muted-foreground">当前没有已加载的插件记录</p> : null}
        </div>
      </CardContent>
    </Card>
  );
}
