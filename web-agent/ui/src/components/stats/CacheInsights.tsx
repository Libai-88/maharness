import type { CacheL3Insights } from '../../cache-types';

const FEEDBACK_TONE: Record<CacheL3Insights['feedback']['status'], 'muted' | 'good' | 'warn' | 'alert'> = {
  none: 'muted',
  ok: 'good',
  watch: 'warn',
  alert: 'alert',
};

/** 缓存运营提示：反馈覆盖率告警 + 命中率骤降归因卡。 */
export default function CacheInsights({ insights }: { insights: CacheL3Insights }) {
  const { feedback, rateDrop, firstRequest } = insights;
  return (
    <section className="stats-insights" aria-label="缓存运营提示">
      <article className="stats-insight-card" data-tone={FEEDBACK_TONE[feedback.status]}>
        <header className="stats-insight-head">
          <span className="stats-insight-kicker">反馈覆盖率</span>
          <b>{feedback.coverage}%</b>
        </header>
        <p>{feedback.message}</p>
        <small>
          有反馈 {feedback.reportedRequests} 次 · 无反馈 {feedback.absentRequests} 次
        </small>
      </article>
      <article className="stats-insight-card" data-tone={rateDrop.dropped ? 'alert' : 'muted'}>
        <header className="stats-insight-head">
          <span className="stats-insight-kicker">命中率归因</span>
          <b>{rateDrop.dropped ? `-${rateDrop.delta}pt` : `${rateDrop.recentRate}%`}</b>
        </header>
        <p>{rateDrop.summary}</p>
        <small>
          近期 {rateDrop.recentRate}% ← 前期 {rateDrop.previousRate}% · 归因：{rateDrop.causeLabel}
        </small>
      </article>
      {firstRequest && (
        <article className="stats-insight-card" data-tone={firstRequest.runs > 0 ? 'good' : 'muted'}>
          <header className="stats-insight-head">
            <span className="stats-insight-kicker">跨 Run 首请求</span>
            <b>{firstRequest.runs > 0 ? `${firstRequest.rate}%` : '—'}</b>
          </header>
          <p>{firstRequest.summary}</p>
          <small>
            续跑首请求 {firstRequest.runs} 次 · 命中 {firstRequest.cacheRead} / 输入 {firstRequest.inputTokens}
          </small>
        </article>
      )}
    </section>
  );
}
