import { money } from '../../voice';
import type { StatsInfo } from '../../types';
import { clampPercent, format } from './stats-utils';

interface Props {
  stats: StatsInfo;
}

function TokenRatio({ tokensIn, tokensOut }: { tokensIn: number | undefined; tokensOut: number | undefined }) {
  const total = (tokensIn ?? 0) + (tokensOut ?? 0);
  const inShare = total > 0 ? clampPercent(((tokensIn ?? 0) / total) * 100) : 0;
  return (
    <div className="stats-token-bar" aria-hidden="true">
      <span className="stats-token-in" style={{ width: `${inShare}%` }} />
      <span className="stats-token-out" style={{ width: `${total > 0 ? 100 - inShare : 0}%` }} />
    </div>
  );
}

export default function StatsLedgerStrip({ stats }: Props) {
  const { overview, cache } = stats;
  const totalTokens = (overview.tokensIn ?? 0) + (overview.tokensOut ?? 0);
  const truncWarn = (overview.truncations ?? 0) > 0;
  return (
    <section className="stats-ledger" aria-label="总账">
      <dl className="stats-ledger-grid">
        <div className="stats-ledger-cell">
          <dt>会话</dt>
          <dd className="stats-ledger-value">{format(overview.sessions)}</dd>
          <dd className="stats-ledger-sub">历史累计</dd>
        </div>
        <div className="stats-ledger-cell">
          <dt>消息</dt>
          <dd className="stats-ledger-value">{format(overview.messages)}</dd>
          <dd className="stats-ledger-sub">用户与助手</dd>
        </div>
        <div className="stats-ledger-cell" data-kind="tokens">
          <dt>Tokens</dt>
          <dd className="stats-ledger-value">
            {format(totalTokens)}
            <TokenRatio tokensIn={overview.tokensIn} tokensOut={overview.tokensOut} />
          </dd>
          <dd className="stats-ledger-sub">
            输入 {format(overview.tokensIn)} · 输出 {format(overview.tokensOut)}
          </dd>
        </div>
        <div className="stats-ledger-cell" data-kind="cost">
          <dt>总成本</dt>
          <dd className="stats-ledger-value">{money(overview.cost)}</dd>
          <dd className="stats-ledger-sub">已含缓存折扣</dd>
        </div>
        <div className="stats-ledger-cell" data-kind="trunc" data-warn={truncWarn}>
          <dt>截断次数</dt>
          <dd className="stats-ledger-value">{format(overview.truncations)}</dd>
          <dd className="stats-ledger-sub">上下文超限自动截断</dd>
        </div>
      </dl>
      {cache && (
        <div className="stats-ledger-foot">
          <span>
            缓存跳过 <b>{format(overview.cacheHitSteps)}</b> 步
          </span>
          <span aria-hidden="true">·</span>
          <span>
            折合省回 <b>{money(cache.savedCost ?? 0)}</b>
          </span>
        </div>
      )}
    </section>
  );
}
