import { useCallback, useEffect, useState } from 'react';
import { Box, OctagonX, RefreshCw, ShieldAlert } from 'lucide-react';
import { sandboxApi, type SandboxEscalationView, type SandboxStatusView } from '../../sandbox-api';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Switch } from '@/components/ui/switch';

const LEVEL_LABEL: Record<'L0' | 'L1' | 'L2', string> = {
  L0: 'L0 兼容（无沙箱）',
  L1: 'L1 Job 限额 + 环境脱敏',
  L2: 'L2 低完整性写隔离',
};
type Level = 'L0' | 'L1' | 'L2';

function LevelControls({
  settings,
  busy,
  onSelect,
}: {
  settings?: SandboxStatusView['settings'];
  busy: boolean;
  onSelect: (l: Level) => void;
}) {
  return (
    <div className="flex flex-wrap items-center gap-2">
      <span className="text-muted-foreground">默认沙箱级别：</span>
      {(['L0', 'L1', 'L2'] as const).map((lvl) => (
        <Button
          key={lvl}
          size="sm"
          variant={settings?.defaultLevel === lvl ? 'default' : 'outline'}
          disabled={busy || !settings}
          onClick={() => onSelect(lvl)}
        >
          {lvl}
        </Button>
      ))}
      <span className="text-xs text-muted-foreground">
        {settings ? `当前：${LEVEL_LABEL[settings.defaultLevel]} · 环境模式 ${settings.envMode}` : '读取配置中…'}
      </span>
    </div>
  );
}

function StatsBadges({ status }: { status: SandboxStatusView | null }) {
  const caps = status?.capabilities;
  const byKind = status?.stats?.byKind;
  const activeCount = typeof status?.activeCount === 'number' ? status.activeCount : 0;
  const rssMb = Math.round((status?.totalRssBytes ?? 0) / (1024 * 1024));
  return (
    <div className="flex flex-wrap gap-2 text-xs">
      <Badge
        variant="outline"
        className={caps?.l1Available ? 'border-emerald-500/40 text-emerald-700 dark:text-emerald-400' : 'text-muted-foreground'}
      >
        {caps?.l1Available ? '原生沙箱 helper 可用' : '沙箱 helper 未就绪'}
      </Badge>
      <Badge variant="outline">
        活跃沙箱 {activeCount} 个 / RSS ≈ {rssMb} MB
      </Badge>
      <Badge variant="outline">
        拦截：路径 {byKind?.path ?? 0} · 网络 {byKind?.network ?? 0} · 进程 {byKind?.process ?? 0}
      </Badge>
      <Badge variant="outline" className="border-amber-500/40 text-amber-700 dark:text-amber-400">
        网络约束：回环白名单代理（proxy-env，非内核硬隔离）
      </Badge>
    </div>
  );
}

type ScopeKey = 'processSandboxEnabled' | 'backgroundSandboxEnabled';

function ScopeControls({
  settings,
  busy,
  onToggle,
}: {
  settings?: SandboxStatusView['settings'];
  busy: boolean;
  onToggle: (key: ScopeKey, next: boolean) => void;
}) {
  return (
    <div className="flex flex-col gap-2 rounded-lg border border-border/60 px-3 py-2.5 text-xs">
      <div className="flex items-center justify-between gap-3">
        <span>一次性外部命令启用沙箱（搜索 rg / 外部 OCR 命令，默认开启，持久化保存）</span>
        <Switch
          aria-label="一次性外部命令启用沙箱"
          checked={settings?.processSandboxEnabled !== false}
          disabled={busy || !settings}
          onCheckedChange={(next) => onToggle('processSandboxEnabled', next)}
        />
      </div>
      <div className="flex items-center justify-between gap-3">
        <span>后台运行命令启用 L1 沙箱（默认关闭，开启后剥离宿主密钥并启用内存/进程数限额）</span>
        <Switch
          aria-label="后台运行命令启用沙箱"
          checked={Boolean(settings?.backgroundSandboxEnabled)}
          disabled={busy || !settings}
          onCheckedChange={(next) => onToggle('backgroundSandboxEnabled', next)}
        />
      </div>
    </div>
  );
}

function EscalationList({
  items,
  busy,
  onDecide,
}: {
  items: SandboxEscalationView[];
  busy: boolean;
  onDecide: (id: string, ok: boolean) => void;
}) {
  return (
    <div className="space-y-2">
      <p className="flex items-center gap-1.5 font-medium">
        <ShieldAlert className="h-4 w-4" /> 最小范围提权申请（{items.length}）
      </p>
      {items.length === 0 ? (
        <p className="text-xs text-muted-foreground">暂无待审批申请。L2 沙箱拒绝未授权写入后，可在此仅批准精确文件路径或网络端点。</p>
      ) : (
        items.map((item) => (
          <div
            key={item.id}
            className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border/70 px-3 py-2 text-xs"
          >
            <div className="min-w-0 flex-1">
              <p className="font-mono break-all">{item.deniedResource?.value}</p>
              <p className="text-muted-foreground">
                {item.deniedResource?.kind} · 会话 {item.sessionKey}
                {item.reason ? ` · ${item.reason}` : ''}
              </p>
            </div>
            <div className="flex gap-2">
              <Button size="sm" disabled={busy} onClick={() => onDecide(item.id, true)}>
                批准仅此资源
              </Button>
              <Button size="sm" variant="outline" disabled={busy} onClick={() => onDecide(item.id, false)}>
                拒绝
              </Button>
            </div>
          </div>
        ))
      )}
    </div>
  );
}

function SandboxCardHeader(props: { busy: boolean; activeCount: number; onRefresh: () => void; onTerminateAll: () => void }) {
  return (
    <CardHeader className="flex flex-row items-start justify-between gap-3 space-y-0">
      <div className="space-y-1">
        <CardTitle className="flex items-center gap-2 text-base">
          <Box className="h-4 w-4" />
          执行沙箱（原生 OS 隔离）
        </CardTitle>
        <CardDescription>子进程 Job 限额、密钥脱敏与 L2 低完整性写隔离；越界写入只放行精确获批资源，绝不全局放开。</CardDescription>
      </div>
      <div className="flex gap-2">
        <Button variant="outline" size="sm" disabled={props.busy} onClick={props.onRefresh}>
          <RefreshCw /> 刷新
        </Button>
        <Button variant="destructive" size="sm" disabled={props.busy || props.activeCount === 0} onClick={props.onTerminateAll}>
          <OctagonX /> 一键全部终止
        </Button>
      </div>
    </CardHeader>
  );
}

function useSandboxPanel() {
  const [status, setStatus] = useState<SandboxStatusView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const refresh = useCallback(async () => {
    try {
      setStatus(await sandboxApi.status());
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }, []);
  useEffect(() => {
    void refresh();
    const timer = setInterval(() => void refresh(), 8000);
    return () => clearInterval(timer);
  }, [refresh]);
  const runAction = async (fn: () => Promise<void>) => {
    setBusy(true);
    try {
      await fn();
      await refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };
  return { status, error, notice, setNotice, busy, runAction };
}

export default function ExecutionSandboxCard() {
  const { status, error, notice, setNotice, busy, runAction } = useSandboxPanel();
  const pending = Array.isArray(status?.pendingEscalations) ? status.pendingEscalations : [];
  const activeCount = typeof status?.activeCount === 'number' ? status.activeCount : 0;
  const selectLevel = (lvl: Level) =>
    void runAction(async () => {
      await sandboxApi.configure({ defaultLevel: lvl });
      setNotice(`默认执行沙箱已切换为 ${LEVEL_LABEL[lvl]}`);
    });
  const terminateAll = () =>
    void runAction(async () => {
      const r = await sandboxApi.terminateAll();
      setNotice(`已请求终止 ${r.terminated} 个活跃沙箱进程树（由 Job Object 回收）`);
    });
  const decide = (id: string, ok: boolean) =>
    void runAction(async () => {
      await sandboxApi.decideEscalation(id, ok);
    });
  const toggleScope = (key: ScopeKey, next: boolean) =>
    void runAction(async () => {
      await sandboxApi.configure({ [key]: next });
      setNotice('外部命令与后台沙箱范围设置已保存并落盘');
    });
  return (
    <Card data-testid="execution-sandbox-card">
      <SandboxCardHeader
        busy={busy}
        activeCount={activeCount}
        onRefresh={() => void runAction(async () => {})}
        onTerminateAll={terminateAll}
      />
      <CardContent className="space-y-4 text-sm">
        <LevelControls settings={status?.settings} busy={busy} onSelect={selectLevel} />
        <ScopeControls settings={status?.settings} busy={busy} onToggle={toggleScope} />
        <StatsBadges status={status} />
        <EscalationList items={pending} busy={busy} onDecide={decide} />
        {notice ? <p className="text-xs text-emerald-700 dark:text-emerald-400">{notice}</p> : null}
        {error ? (
          <Alert variant="destructive">
            <AlertDescription>执行沙箱接口异常：{error}</AlertDescription>
          </Alert>
        ) : null}
      </CardContent>
    </Card>
  );
}
