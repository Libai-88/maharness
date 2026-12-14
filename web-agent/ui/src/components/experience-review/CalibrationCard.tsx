import { UserCheck } from 'lucide-react';
import type { AIUserReview, ExperienceAudit } from '../../experience-api';
import { Button } from '../ui/button';
import type { CalibrationDimension } from './shared';
import { dimensionLabels } from './shared';

type Verdict = 'agree' | 'disagree' | 'inconclusive';

function CalibrationDimensionRow({
  dimension,
  edited,
  evidenceIndex,
  onChange,
}: {
  dimension: AIUserReview['dimensions'][number];
  edited: CalibrationDimension;
  evidenceIndex: AIUserReview['evidenceIndex'];
  onChange: (next: CalibrationDimension) => void;
}) {
  return (
    <div className="rounded-md bg-muted/40 p-2">
      <div className="flex items-center gap-2">
        <span className="min-w-0 flex-1 text-sm">{dimensionLabels[dimension.id] ?? dimension.id}</span>
        <select
          aria-label={`人工评分 ${dimensionLabels[dimension.id] ?? dimension.id}`}
          className="rounded-md border bg-background px-2 py-1 text-xs"
          value={edited.score ?? ''}
          onChange={(event) =>
            onChange({
              ...edited,
              score: event.target.value === '' ? null : (Number(event.target.value) as CalibrationDimension['score']),
            })
          }
        >
          <option value="">N/A</option>
          {[1, 2, 3, 4, 5].map((score) => (
            <option key={score} value={score}>
              {score}/5
            </option>
          ))}
        </select>
      </div>
      <textarea
        aria-label={`人工理由 ${dimensionLabels[dimension.id] ?? dimension.id}`}
        className="mt-2 min-h-16 w-full rounded-md border bg-background p-2 text-xs"
        value={edited.reason}
        onChange={(event) => onChange({ ...edited, reason: event.target.value })}
      />
      <select
        multiple
        size={Math.min(3, Math.max(1, evidenceIndex.length))}
        aria-label={`人工证据 ${dimensionLabels[dimension.id] ?? dimension.id}`}
        className="mt-2 w-full rounded-md border bg-background p-1 text-[11px]"
        value={edited.evidenceRefs}
        onChange={(event) =>
          onChange({ ...edited, evidenceRefs: [...event.target.selectedOptions].map((option) => option.value) })
        }
      >
        {evidenceIndex.map((evidence) => (
          <option key={evidence.id} value={evidence.id}>
            {evidence.label} · {evidence.id}
          </option>
        ))}
      </select>
    </div>
  );
}

function CalibrationAudits({ humanAudits, aiAudits }: { humanAudits: ExperienceAudit[]; aiAudits: ExperienceAudit[] }) {
  return (
    <>
      {humanAudits.map((audit) => (
        <div key={audit.id} className="mt-2 rounded-md bg-muted p-2 text-xs">
          <p>
            {audit.verdict} · {audit.summary} · {new Date(audit.createdAt).toLocaleString()}
          </p>
          {audit.dimensions && (
            <p className="mt-1 text-muted-foreground">
              {audit.dimensions
                .map(
                  (dimension) =>
                    `${dimensionLabels[dimension.id] ?? dimension.id} ${dimension.score === null ? 'N/A' : `${dimension.score}/5`}${dimension.reason ? `（${dimension.reason}）` : ''}`,
                )
                .join(' · ')}
            </p>
          )}
        </div>
      ))}
      {aiAudits.map((audit) => (
        <p key={audit.id} className="mt-2 rounded-md border p-2 text-xs">
          独立复核：{audit.verdict} · {audit.summary} · {audit.inputTokens ?? 0} / {audit.outputTokens ?? 0} token · $
          {(audit.costUsd ?? 0).toFixed(6)}
        </p>
      ))}
    </>
  );
}

function CalibrationForm({
  review,
  calibration,
  verdict,
  dimensions,
  onCalibrationChange,
  onVerdictChange,
  onDimensionsChange,
}: {
  review: AIUserReview;
  calibration: string;
  verdict: Verdict;
  dimensions: Record<string, CalibrationDimension>;
  onCalibrationChange: (value: string) => void;
  onVerdictChange: (value: Verdict) => void;
  onDimensionsChange: (updater: (values: Record<string, CalibrationDimension>) => Record<string, CalibrationDimension>) => void;
}) {
  return (
    <>
      <select
        className="rounded-md border bg-background px-3 py-2 text-sm"
        aria-label="人工校准结论"
        value={verdict}
        onChange={(event) => onVerdictChange(event.target.value as Verdict)}
      >
        <option value="agree">认可 AI 复盘</option>
        <option value="disagree">不认可</option>
        <option value="inconclusive">暂不能判断</option>
      </select>
      <textarea
        className="min-h-20 rounded-md border bg-background p-2 text-sm"
        aria-label="人工校准说明"
        value={calibration}
        onChange={(event) => onCalibrationChange(event.target.value)}
        placeholder="补充人类验收、目标变化或主观判断…"
      />
      <details className="rounded-md border p-2">
        <summary className="cursor-pointer text-sm font-medium">逐维度人工校准</summary>
        <div className="mt-2 grid gap-2 md:grid-cols-2">
          {review.dimensions.map((dimension) => (
            <CalibrationDimensionRow
              key={dimension.id}
              dimension={dimension}
              edited={dimensions[dimension.id] ?? dimension}
              evidenceIndex={review.evidenceIndex}
              onChange={(next) => onDimensionsChange((values) => ({ ...values, [dimension.id]: next }))}
            />
          ))}
        </div>
      </details>
    </>
  );
}

function CalibrationActions({ review, busy, canCalibrate, onCalibrate, onAction }: {
  review: AIUserReview;
  busy: string;
  canCalibrate: boolean;
  onCalibrate: () => void;
  onAction: (kind: 'cancel' | 'deepen' | 'audit') => void;
}) {
  return (
    <div className="flex flex-wrap gap-2">
      <Button size="sm" variant="outline" disabled={!canCalibrate || !!busy} onClick={onCalibrate}>
        追加人工校准
      </Button>
      <Button size="sm" variant="outline" disabled={!!busy || !review.dimensions.length} onClick={() => onAction('audit')}>
        独立复核（最多 2,000 输入 / 500 输出）
      </Button>
      {review.status === 'insufficient_evidence' && (
        <Button size="sm" disabled={!!busy} onClick={() => onAction('deepen')}>
          继续深入分析
        </Button>
      )}
    </div>
  );
}

export function CalibrationCard({
  review,
  audits,
  busy,
  calibration,
  verdict,
  dimensions,
  onCalibrationChange,
  onVerdictChange,
  onDimensionsChange,
  onCalibrate,
  onAction,
}: {
  review: AIUserReview;
  audits: ExperienceAudit[];
  busy: string;
  calibration: string;
  verdict: Verdict;
  dimensions: Record<string, CalibrationDimension>;
  onCalibrationChange: (value: string) => void;
  onVerdictChange: (value: Verdict) => void;
  onDimensionsChange: (updater: (values: Record<string, CalibrationDimension>) => Record<string, CalibrationDimension>) => void;
  onCalibrate: () => void;
  onAction: (kind: 'cancel' | 'deepen' | 'audit') => void;
}) {
  const humanAudits = audits.filter((audit) => audit.source === 'human');
  const aiAudits = audits.filter((audit) => audit.source === 'ai');
  return (
    <div>
      <p className="mb-2 flex items-center gap-2 text-sm font-medium">
        <UserCheck className="size-4" />
        人工校准
      </p>
      <p className="text-xs text-muted-foreground">校准追加保存，不改写事实或原始 AI 评分。</p>
      <div className="mt-2 flex flex-col gap-2">
        <CalibrationForm
          review={review}
          calibration={calibration}
          verdict={verdict}
          dimensions={dimensions}
          onCalibrationChange={onCalibrationChange}
          onVerdictChange={onVerdictChange}
          onDimensionsChange={onDimensionsChange}
        />
        <CalibrationActions
          review={review}
          busy={busy}
          canCalibrate={!!calibration.trim()}
          onCalibrate={onCalibrate}
          onAction={onAction}
        />
      </div>
      <CalibrationAudits humanAudits={humanAudits} aiAudits={aiAudits} />
    </div>
  );
}
