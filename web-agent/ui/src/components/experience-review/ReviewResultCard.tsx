import { Bot, RefreshCw, ShieldCheck } from 'lucide-react';
import type { AIUserReview, ExperienceFinding } from '../../experience-api';
import { Badge } from '../ui/badge';
import { Button } from '../ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '../ui/card';
import { CalibrationCard } from './CalibrationCard';
import { ScoreRow, gateLabels, statusLabels, verdictLabels } from './shared';

export function ReviewFacts({ review }: { review: AIUserReview }) {
  return (
    <div>
      <p className="mb-2 flex items-center gap-2 text-sm font-medium">
        <ShieldCheck className="size-4" />
        实际发生
      </p>
      <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-5">
        {Object.entries(review.facts.gates).map(([key, passed]) => (
          <div key={key} className="rounded-md border p-2 text-xs">
            <span className={passed ? 'text-emerald-700 dark:text-emerald-400' : 'text-destructive'}>{passed ? '通过' : '未通过'}</span>
            <p className="mt-1">{gateLabels[key] ?? key}</p>
          </div>
        ))}
      </div>
      {review.facts.anomalies.length > 0 && (
        <div className="mt-2 flex flex-col gap-1">
          {review.facts.anomalies.map((item) => (
            <p key={`${item.code}|${item.summary}`} className="break-words text-xs">
              <Badge variant={item.severity === 'P0' || item.severity === 'P1' ? 'destructive' : 'outline'}>{item.severity}</Badge>{' '}
              <span className="ml-2">
                {item.summary}
                {item.occurrences > 1 ? ` · 出现 ${item.occurrences} 次` : ''}
              </span>
            </p>
          ))}
        </div>
      )}
      <p className="mt-2 text-xs text-muted-foreground">
        工具 {review.facts.totals.toolCalls} 次 · 模型 {review.facts.totals.modelCalls} 次 · 失败 {review.facts.totals.failedTools} · 重复{' '}
        {review.facts.totals.duplicateTools} · 审批等待 {review.facts.totals.approvalWaits} · 产物 {review.facts.totals.artifacts}
        {review.facts.omittedRuns ? ` · 另有 ${review.facts.omittedRuns} 条运行计入汇总` : ''}
      </p>
      <p className="mt-1 text-xs text-muted-foreground">
        模型输入 {review.facts.totals.modelInputTokens ?? 0} · 输出 {review.facts.totals.modelOutputTokens ?? 0} token · 成本 $
        {(review.facts.totals.modelCostUsd ?? 0).toFixed(6)} · 调用失败 {review.facts.totals.modelFailures ?? 0}
      </p>
    </div>
  );
}

function ReviewDimensions({ review }: { review: AIUserReview }) {
  return (
    <div>
      <p className="mb-2 flex items-center gap-2 text-sm font-medium">
        <Bot className="size-4" />
        AI 用户复盘
      </p>
      {review.selfEvaluationBias?.detected && <p className="mb-2 text-xs text-destructive">自评偏差：{review.selfEvaluationBias.reason}</p>}
      <div className="grid gap-2 md:grid-cols-2">
        {review.dimensions.map((dimension) => (
          <ScoreRow key={dimension.id} dimension={dimension} />
        ))}
      </div>
      {review.observations.length > 0 && (
        <div className="mt-3 flex flex-col gap-1">
          {review.observations.map((item, index) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: 观察项结构只有 kind 与自由文本，位置即身份
            <p key={index} className="text-sm">
              <span className={item.kind === 'positive' ? 'text-emerald-700 dark:text-emerald-400' : 'text-amber-700 dark:text-amber-400'}>
                {item.kind === 'positive' ? '正向' : '摩擦'}
              </span>{' '}
              · {item.summary}
              {item.cost ? ` · ${item.cost}` : ''}
            </p>
          ))}
        </div>
      )}
      {review.evidenceGaps.length > 0 && <p className="mt-2 text-xs text-muted-foreground">证据缺口：{review.evidenceGaps.join('；')}</p>}
    </div>
  );
}

function ReviewSuggestions({
  review,
  findings,
  busy,
  onAdopt,
}: {
  review: AIUserReview;
  findings: ExperienceFinding[];
  busy: string;
  onAdopt: (suggestionId: string) => void;
}) {
  return (
    <div>
      <p className="mb-2 text-sm font-medium">带证据的改进建议</p>
      {review.suggestions.length === 0 && <p className="text-sm text-muted-foreground">没有建议。</p>}
      <div className="flex flex-col gap-2">
        {review.suggestions.map((suggestion) => {
          const adopted = findings.find((finding) => finding.suggestionId === suggestion.id);
          return (
            <div key={suggestion.id} className="rounded-md border p-3">
              <div className="flex flex-wrap items-center gap-2">
                <span className="flex-1 text-sm font-medium">{suggestion.title}</span>
                <Badge variant="outline">
                  {suggestion.category} · {suggestion.impact} · {Math.round(suggestion.confidence * 100)}%
                </Badge>
                {adopted ? (
                  <Badge variant="secondary">{adopted.status}</Badge>
                ) : (
                  <Button size="sm" variant="outline" disabled={!!busy} onClick={() => onAdopt(suggestion.id)}>
                    加入问题池
                  </Button>
                )}
              </div>
              <p className="mt-1 text-xs">{suggestion.detail}</p>
              <p className="mt-1 break-all text-[11px] text-muted-foreground">{suggestion.evidenceRefs.join('、')}</p>
            </div>
          );
        })}
      </div>
    </div>
  );
}

function ReviewEvidence({ review }: { review: AIUserReview }) {
  return (
    <details>
      <summary className="cursor-pointer text-sm font-medium">取证片段 · {review.evidence.length}</summary>
      <div className="mt-2 flex flex-col gap-2">
        {review.evidence.map((item) => (
          <details key={item.ref} className="rounded-md border p-2">
            <summary className="cursor-pointer break-all text-xs">
              {item.label} · {item.tokens} token · {item.hash.slice(0, 12)}
            </summary>
            <pre className="mt-2 max-h-64 overflow-auto whitespace-pre-wrap break-all text-xs">{item.text}</pre>
          </details>
        ))}
      </div>
    </details>
  );
}

function ReviewHeader({ review }: { review: AIUserReview }) {
  return (
    <CardHeader>
      <div className="flex flex-wrap items-center gap-2">
        <CardTitle>复盘结果</CardTitle>
        <Badge variant={review.verdict === 'negative' ? 'destructive' : review.verdict === 'positive' ? 'secondary' : 'outline'}>
          {statusLabels[review.status] ?? review.status} · {verdictLabels[review.verdict] ?? review.verdict}
        </Badge>
        {review.crossModel && <Badge variant="outline">跨模型</Badge>}
      </div>
      <CardDescription>
        {review.providerId} / {review.model} · {review.path === 'fast' ? '快速' : '聚焦'} · {review.calls} 次调用 ·{' '}
        {review.budget.inputTokens + review.budget.outputTokens} token · ${review.budget.costUsd.toFixed(6)}
      </CardDescription>
    </CardHeader>
  );
}

export type ReviewResultProps = {
  review: AIUserReview;
  audits: Parameters<typeof CalibrationCard>[0]['audits'];
  findings: ExperienceFinding[];
  busy: string;
  active: boolean;
  calibration: string;
  calibrationVerdict: 'agree' | 'disagree' | 'inconclusive';
  calibrationDimensions: Parameters<typeof CalibrationCard>[0]['dimensions'];
  onCalibrationChange: (value: string) => void;
  onCalibrationVerdictChange: (value: 'agree' | 'disagree' | 'inconclusive') => void;
  onCalibrationDimensionsChange: Parameters<typeof CalibrationCard>[0]['onDimensionsChange'];
  onCalibrate: () => void;
  onAction: (kind: 'cancel' | 'deepen' | 'audit') => void;
  onAdopt: (suggestionId: string) => void;
};

export function ReviewResultCard(props: ReviewResultProps) {
  const { review, audits, findings, busy, active, onAction, onAdopt } = props;
  return (
    <Card data-testid="experience-review-result">
      <ReviewHeader review={review} />
      <CardContent className="flex flex-col gap-4">
        {active && (
          <div className="flex items-center gap-2">
            <RefreshCw className="size-4 animate-spin" />
            <span className="text-sm">正在读取事实与按需证据…</span>
            <Button size="sm" variant="outline" disabled={busy === 'cancel'} onClick={() => onAction('cancel')}>
              取消
            </Button>
          </div>
        )}
        {review.error && (
          <p role="alert" className="text-sm">
            {review.error}
          </p>
        )}
        <ReviewFacts review={review} />
        <ReviewDimensions review={review} />
        <ReviewSuggestions review={review} findings={findings} busy={busy} onAdopt={onAdopt} />
        <CalibrationCard
          review={review}
          audits={audits}
          busy={busy}
          calibration={props.calibration}
          verdict={props.calibrationVerdict}
          dimensions={props.calibrationDimensions}
          onCalibrationChange={props.onCalibrationChange}
          onVerdictChange={props.onCalibrationVerdictChange}
          onDimensionsChange={props.onCalibrationDimensionsChange}
          onCalibrate={props.onCalibrate}
          onAction={onAction}
        />
        <ReviewEvidence review={review} />
      </CardContent>
    </Card>
  );
}
