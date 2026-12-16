import { runLabels, type RunInfo } from '../../run-api';
import ExperienceReviewPanel from '../ExperienceReviewPanel';

interface Props {
  reviewable: RunInfo[];
  selectedReviewRuns: RunInfo[];
  reviewIds: string[];
  onToggle: (run: RunInfo) => void;
}

export default function ReviewSeat({ reviewable, selectedReviewRuns, reviewIds, onToggle }: Props) {
  const first = selectedReviewRuns[0];
  return (
    <section className="runs-seat" aria-labelledby="runs-review-seat-title">
      <header className="runs-seat-head">
        <div className="runs-seat-copy">
          <p className="runs-eyebrow" aria-hidden="true">
            复盘席 · AI 用户复盘
          </p>
          <h2 id="runs-review-seat-title" className="runs-seat-title">
            AI 用户复盘
          </h2>
          <p className="runs-seat-desc">
            选择 1 至 10 条同一原始模型的已结束运行，由原模型在新上下文中复盘自己的使用历程。右侧“诊断与子任务”提供单次快捷入口。
          </p>
        </div>
        <span className="runs-seat-count" data-filled={reviewIds.length > 0 ? 'true' : 'false'}>
          已选 {reviewIds.length} / 10
        </span>
      </header>
      <fieldset className="runs-ballots" aria-label="选择复盘运行">
        {reviewable.map((run) => {
          const checked = reviewIds.includes(run.id);
          const compatible = !!first && run.providerId === first.providerId && run.model === first.model;
          const disabled = !checked && ((!compatible && reviewIds.length > 0) || reviewIds.length >= 10);
          return (
            <label
              key={run.id}
              className="runs-ballot"
              data-checked={checked ? 'true' : 'false'}
              data-disabled={disabled ? 'true' : 'false'}
            >
              <input type="checkbox" className="runs-ballot-check" checked={checked} disabled={disabled} onChange={() => onToggle(run)} />
              <span className="runs-ballot-copy">
                <span className="runs-ballot-title">{run.objective}</span>
                <span className="runs-ballot-meta">
                  {run.providerId} / {run.model} · {runLabels[run.status]}
                </span>
              </span>
            </label>
          );
        })}
      </fieldset>
      {reviewIds.length > 0 ? (
        <div className="runs-review-sheet">
          <ExperienceReviewPanel runIds={reviewIds} />
        </div>
      ) : (
        <p className="runs-seat-hint">尚未生成 AI 用户复盘。复盘只由你主动触发。</p>
      )}
    </section>
  );
}
