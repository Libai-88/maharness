// ui/src/components/settings/local-engines/LocalEngineCard.tsx —— 单个本地引擎的状态与操作卡。
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Switch } from '@/components/ui/switch';
import { Notice } from '../../settings-common';
import type { LocalEngineProbeResponse, LocalEngineStatusWire, LocalEngineWire } from '../../../generated/contracts';

const FAILURE_LABELS: Record<string, string> = {
  timeout: '超时',
  cancelled: '已取消',
  spawn_error: '启动失败',
  nonzero_exit: '退出码非零',
  invalid_output: '输出无效',
  rate_limited: '被限流',
  engine_busy: '排队已满',
  cost_exceeded: '超出成本上限',
};

function EngineHeader({ engine, busy, onToggle }: { engine: LocalEngineWire; busy: boolean; onToggle: (checked: boolean) => void }) {
  const commandLine = [engine.command, ...engine.args].join(' ');
  return (
    <div className="flex flex-wrap items-start justify-between gap-3">
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-2">
          <span className="settings-state-dot" data-on={engine.enabled} aria-hidden="true" />
          <span className="text-sm font-medium">{engine.displayName}</span>
          <code className="rounded bg-muted px-1.5 py-0.5 font-mono text-[11px] text-muted-foreground">{engine.id}</code>
        </div>
        <p className="mt-1 break-all font-mono text-xs text-muted-foreground" title={commandLine}>
          {commandLine}
        </p>
      </div>
      <Switch
        checked={engine.enabled}
        disabled={busy}
        aria-label={`${engine.enabled ? '停用' : '启用'}本地引擎 ${engine.displayName}`}
        onCheckedChange={onToggle}
      />
    </div>
  );
}

function StatusLine({ status }: { status?: LocalEngineStatusWire }) {
  if (!status) return null;
  const pieces = [`运行 ${status.running}/${status.maxConcurrency}`, `排队 ${status.queued}/${status.maxQueue}`];
  if (status.cooldownRemainingMs > 0) pieces.push(`限流冷却 ${Math.ceil(status.cooldownRemainingMs / 1000)}s`);
  if (status.lastFailure) pieces.push(`最近失败：${FAILURE_LABELS[status.lastFailure] ?? status.lastFailure}`);
  if (status.lastDurationMs !== undefined) pieces.push(`最近耗时 ${status.lastDurationMs}ms`);
  return <p className="text-xs text-muted-foreground">{pieces.join(' · ')}</p>;
}

function EngineBadges({ engine }: { engine: LocalEngineWire }) {
  return (
    <div className="flex flex-wrap items-center gap-1.5">
      <Badge variant="outline">{engine.protocol === 'acp' ? 'ACP v1' : 'JSONL'}</Badge>
      <Badge variant={engine.enabled ? 'secondary' : 'outline'}>{engine.enabled ? '已启用' : '已停用'}</Badge>
      {engine.allowWrite && <Badge variant="outline">写模式 · 审批</Badge>}
      {engine.sessionResume && <Badge variant="outline">连续会话</Badge>}
      <Badge variant="outline">只读/审查</Badge>
      <Badge variant={engine.allowWrite ? 'secondary' : 'outline'}>{engine.allowWrite ? '可写 · 隔离 worktree' : '不可写'}</Badge>
      {(engine.maxRetries ?? 0) > 0 && <Badge variant="outline">失败重试 {engine.maxRetries}</Badge>}
      {(engine.maxCostUsd ?? 0) > 0 && <Badge variant="outline">成本上限 ${engine.maxCostUsd}</Badge>}
      <span className="text-xs text-muted-foreground">
        超时 {Math.round(engine.timeoutMs / 1000)}s · 间隔 {engine.minIntervalMs}ms · 冷却 {Math.round(engine.rateLimitCooldownMs / 1000)}s
      </span>
    </div>
  );
}

function ProbeResult({ result }: { result?: LocalEngineProbeResponse }) {
  if (!result) return null;
  return (
    <Notice ok={result.ok}>
      {result.ok
        ? `命令可用：${result.resolvedPath ?? result.command}（${result.durationMs}ms）`
        : `命令探测失败：${result.error ?? '未找到可执行文件'}`}
    </Notice>
  );
}

function EngineActions({
  probing,
  busy,
  onProbe,
  onEdit,
  onRemove,
}: {
  probing: boolean;
  busy: boolean;
  onProbe: () => void;
  onEdit: () => void;
  onRemove: () => void;
}) {
  return (
    <div className="flex flex-wrap items-center gap-2">
      <Button variant="outline" size="sm" onClick={onProbe} disabled={probing || busy}>
        {probing ? '探测中…' : '测试命令'}
      </Button>
      <Button variant="outline" size="sm" onClick={onEdit} disabled={busy}>
        编辑
      </Button>
      <Button variant="ghost" size="sm" className="ml-auto text-muted-foreground hover:text-destructive" onClick={onRemove} disabled={busy}>
        删除
      </Button>
    </div>
  );
}

export default function LocalEngineCard({
  engine,
  probing,
  probeResult,
  busy,
  onToggle,
  onProbe,
  onEdit,
  onRemove,
}: {
  engine: LocalEngineWire;
  probing: boolean;
  probeResult?: LocalEngineProbeResponse;
  busy: boolean;
  onToggle: (checked: boolean) => void;
  onProbe: () => void;
  onEdit: () => void;
  onRemove: () => void;
}) {
  return (
    <div className="flex flex-col gap-3 rounded-xl border border-border/70 bg-background/60 p-4">
      <EngineHeader engine={engine} busy={busy} onToggle={onToggle} />
      <EngineBadges engine={engine} />
      <StatusLine status={engine.status} />
      <ProbeResult result={probeResult} />
      <EngineActions probing={probing} busy={busy} onProbe={onProbe} onEdit={onEdit} onRemove={onRemove} />
    </div>
  );
}
