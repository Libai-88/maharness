import { Bot, RefreshCw } from 'lucide-react';
import type { AIUserReviewEstimate } from '../../experience-api';
import { Button } from '../ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '../ui/card';

type Alternative = { providerId: string; model: string };

function AlternativeModelPicker({
  models,
  alternative,
  onChange,
  onRetry,
}: {
  models: Array<{ provider: string; model: string }>;
  alternative?: Alternative;
  onChange: (next?: Alternative) => void;
  onRetry: () => void;
}) {
  return (
    <div className="rounded-md border border-destructive/40 bg-destructive/5 p-3">
      <p className="flex items-center gap-2 font-medium">原工作模型不可用，必须显式选择替代模型</p>
      <div className="mt-2 grid gap-2 sm:grid-cols-2">
        <select
          className="rounded-md border bg-background px-3 py-2"
          aria-label="替代复盘模型"
          value={alternative ? `${alternative.providerId}\u0000${alternative.model}` : ''}
          onChange={(event) => {
            const [providerId, model] = event.target.value.split('\u0000');
            onChange(providerId && model ? { providerId, model } : undefined);
          }}
        >
          <option value="">选择替代模型</option>
          {models.map((item) => (
            <option key={`${item.provider}@${item.model}`} value={`${item.provider}\u0000${item.model}`}>
              {item.provider} / {item.model}
            </option>
          ))}
        </select>
        <Button variant="outline" onClick={onRetry}>
          重新估算
        </Button>
      </div>
    </div>
  );
}

function EstimateSummary({ estimate }: { estimate: AIUserReviewEstimate }) {
  return (
    <CardContent className="flex flex-col gap-3 text-sm">
      <p>
        原工作模型：{estimate.originalProviderId} / {estimate.originalModel}
      </p>
      <p>
        复盘模型：{estimate.providerId} / {estimate.model}
        {estimate.crossModel ? '（跨模型，需明确确认）' : ''}
      </p>
      <p>
        路径：{estimate.path === 'fast' ? '快速复盘' : '聚焦取证'} · {estimate.runCount} 个运行 · 输入上限 {estimate.inputTokenLimit} token
        · 输出上限 {estimate.outputTokenLimit} token
      </p>
      <p>
        预计费用：{estimate.estimatedCostUsd === null ? '未知，将按模型账本结算' : `$${estimate.estimatedCostUsd.toFixed(6)}`} · 价格来源：
        {estimate.costSource}
      </p>
    </CardContent>
  );
}

function EstimateActions({
  estimate,
  busy,
  onStart,
  onDismiss,
}: {
  estimate: AIUserReviewEstimate;
  busy: string;
  onStart: () => void;
  onDismiss: () => void;
}) {
  return (
    <div className="flex flex-wrap gap-2">
      <Button disabled={busy === 'start'} onClick={onStart}>
        {busy === 'start' ? <RefreshCw className="animate-spin" /> : <Bot />}
        {estimate.crossModel ? '确认跨模型复盘' : '开始复盘'}
      </Button>
      <Button variant="ghost" onClick={onDismiss}>
        取消
      </Button>
    </div>
  );
}

export function ReviewEstimateCard({
  estimate,
  models,
  alternative,
  busy,
  onAlternativeChange,
  onDismiss,
  onRequestEstimate,
  onStart,
}: {
  estimate: AIUserReviewEstimate;
  models: Array<{ provider: string; model: string }>;
  alternative?: Alternative;
  busy: string;
  onAlternativeChange: (next?: Alternative) => void;
  onDismiss: () => void;
  onRequestEstimate: () => void;
  onStart: () => void;
}) {
  return (
    <Card>
      <CardHeader>
        <CardTitle>本次复盘范围</CardTitle>
        <CardDescription>确认模型、预算和取证路径后才会调用模型。</CardDescription>
      </CardHeader>
      <EstimateSummary estimate={estimate} />
      <CardContent className="flex flex-col gap-3">
        {!estimate.available && (
          <AlternativeModelPicker models={models} alternative={alternative} onChange={onAlternativeChange} onRetry={onRequestEstimate} />
        )}
        {estimate.available && <EstimateActions estimate={estimate} busy={busy} onStart={onStart} onDismiss={onDismiss} />}
      </CardContent>
    </Card>
  );
}
