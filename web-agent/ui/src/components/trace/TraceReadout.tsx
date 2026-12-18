import { cacheReadout, costReadout, stepBreakdown, type TraceStats } from './trace-metrics';

function NoteParts({ parts }: { parts: string[] }) {
  return (
    <>
      {parts.map((part, index) => (
        <span key={part}>
          {index > 0 && ' · '}
          <span className="rt-note-part">{part}</span>
        </span>
      ))}
    </>
  );
}

/** ② 读数窗：缓存命中率 ｜ 本次成本 ｜ 命中条 ｜ 步骤构成条 + 计数带 */
export default function TraceReadout({ stats }: { stats: TraceStats }) {
  const cache = cacheReadout(stats);
  const cost = costReadout(stats.trace);
  const mix = stepBreakdown(stats.trace);
  const width = (value: number) => (mix.total > 0 ? `${(value / mix.total) * 100}%` : '0%');

  return (
    <div className="rt-readout" data-testid="trace-readout">
      <div className="rt-gauges">
        <div className="rt-gauge">
          <span className="rt-gauge-label">缓存命中率{cache.isReal ? '' : '（估算）'}</span>
          <span className="rt-gauge-value">
            {cache.rate}
            <span className="rt-unit">%</span>
          </span>
          <span className="rt-meter" data-estimated={cache.isReal ? 'false' : 'true'} aria-hidden="true">
            <i style={{ width: `${cache.rate}%` }} />
          </span>
          <span className="rt-gauge-note">
            <NoteParts parts={cache.parts} />
          </span>
        </div>
        <div className="rt-gauge">
          <span className="rt-gauge-label">本次成本</span>
          <span className="rt-gauge-value">{cost.cost}</span>
          <span className="rt-gauge-note">
            <NoteParts parts={cost.parts} />
          </span>
        </div>
      </div>
      <div className="rt-mix">
        {mix.total > 0 && (
          <span className="rt-mix-bar" aria-hidden="true">
            {mix.llm > 0 && <i data-tone="llm" style={{ width: width(mix.llm) }} />}
            {mix.tool > 0 && <i data-tone="tool" style={{ width: width(mix.tool) }} />}
            {mix.rest > 0 && <i data-tone="rest" style={{ width: width(mix.rest) }} />}
          </span>
        )}
        <span className="rt-mix-legend">
          <span className="rt-k" data-tone="total">
            步骤 {mix.total}
          </span>
          <span className="rt-k" data-tone="llm">
            LLM {mix.llm}
          </span>
          <span className="rt-k" data-tone="tool">
            工具 {mix.tool}
          </span>
          {mix.rest > 0 && (
            <span className="rt-k" data-tone="rest">
              其余 {mix.rest}
            </span>
          )}
        </span>
      </div>
    </div>
  );
}
