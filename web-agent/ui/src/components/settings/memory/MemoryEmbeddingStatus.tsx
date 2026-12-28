import { CheckCircle2, Loader2, PlugZap, Save, Trash2, XCircle } from 'lucide-react';
import { cn } from 'cn';
import type { MemoryEmbeddingViewWire } from '@/generated/contracts';
import {
  EMBEDDING_KEY_SOURCE_LABELS,
  EMBEDDING_SOURCE_LABELS,
  EMBEDDING_STATUS_LABELS,
  EMBEDDING_STATUS_VARIANTS,
} from './memory-embedding-draft';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';

export function EmbeddingStatus({ view }: { view: MemoryEmbeddingViewWire }) {
  const limited = view.budget.tokensLimit > 0 || view.budget.costLimit > 0;
  const percent = Math.min(100, Math.max(0, view.budget.usedPercent));
  return (
    <div className="flex flex-col gap-2 rounded-xl border border-border/70 bg-muted/25 px-4 py-3" data-testid="memory-embedding-status">
      <div className="flex flex-wrap items-center gap-2">
        <Badge variant={EMBEDDING_STATUS_VARIANTS[view.status]}>{EMBEDDING_STATUS_LABELS[view.status]}</Badge>
        <Badge variant="secondary">来源：{EMBEDDING_SOURCE_LABELS[view.source]}</Badge>
        <Badge variant={view.apiKeySource === 'none' && view.apiKeyRef ? 'outline' : 'secondary'}>
          密钥：{EMBEDDING_KEY_SOURCE_LABELS[view.apiKeySource]}
        </Badge>
        {view.apiKeyRef && (
          <span className="text-xs text-muted-foreground" data-testid="memory-embedding-key-ref">
            保管库引用：{view.apiKeyRef}
          </span>
        )}
        {view.source === 'service' && view.serviceModel && (
          <span className="text-xs text-muted-foreground">宿主模型：{view.serviceModel}</span>
        )}
        <span className="ml-auto text-[11px] text-muted-foreground">统计周期 {view.usage.period}</span>
      </div>
      <div
        role="progressbar"
        aria-label="Embedding 月度预算已用比例"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={Math.round(percent)}
        className="h-2 w-full overflow-hidden rounded-full bg-muted"
      >
        <div
          className={cn('h-full rounded-full transition-[width]', view.status === 'exceeded' ? 'bg-destructive' : 'bg-primary')}
          style={{ width: `${limited ? percent : 0}%` }}
        />
      </div>
      <p className="text-xs leading-relaxed text-muted-foreground">
        本月调用 {view.usage.calls} 次 · 失败 {view.usage.failures} 次 · 预算拒绝 {view.usage.budgetDenied} 次 · 消耗{' '}
        {view.budget.tokensUsed} tokens · 估算成本 ${view.usage.estimatedCostUsd.toFixed(4)}；预算上限{' '}
        {view.budget.tokensLimit > 0 ? `${view.budget.tokensLimit} tokens` : '不限'} /{' '}
        {view.budget.costLimit > 0 ? `$${view.budget.costLimit}` : '不限'}，已用 {view.budget.usedPercent}%。
      </p>
      {view.usage.lastError && <p className="text-xs text-destructive">最近错误：{view.usage.lastError}</p>}
    </div>
  );
}

export function EmbeddingActions(props: {
  busy: boolean;
  testing: boolean;
  problem: string | null;
  testResult: { ok: boolean; text: string } | null;
  hasStoredKey?: boolean;
  onTest: () => void;
  onSave: () => void;
  onClearKey?: () => void;
}) {
  return (
    <div className="flex flex-col gap-2">
      {props.problem && (
        <p className="text-sm text-destructive" role="alert">
          {props.problem}
        </p>
      )}
      {props.testResult && (
        <p
          role={props.testResult.ok ? 'status' : 'alert'}
          data-testid="memory-embedding-test-result"
          className={cn(
            'flex items-start gap-1.5 text-sm',
            props.testResult.ok ? 'text-emerald-700 dark:text-emerald-400' : 'text-destructive',
          )}
        >
          {props.testResult.ok ? <CheckCircle2 className="mt-0.5 size-4 shrink-0" /> : <XCircle className="mt-0.5 size-4 shrink-0" />}
          <span>{props.testResult.text}</span>
        </p>
      )}
      <div className="flex flex-wrap justify-end gap-2">
        {props.hasStoredKey && props.onClearKey && (
          <Button type="button" size="sm" variant="outline" disabled={props.busy || props.testing} onClick={props.onClearKey}>
            <Trash2 />
            清除保管库密钥
          </Button>
        )}
        <Button type="button" size="sm" variant="outline" disabled={props.busy || props.testing} onClick={props.onTest}>
          {props.testing ? <Loader2 className="animate-spin" /> : <PlugZap />}
          测试连接
        </Button>
        <Button type="submit" size="sm" disabled={props.busy || props.testing}>
          {props.busy ? <Loader2 className="animate-spin" /> : <Save />}
          保存 Embedding 配置
        </Button>
      </div>
    </div>
  );
}
