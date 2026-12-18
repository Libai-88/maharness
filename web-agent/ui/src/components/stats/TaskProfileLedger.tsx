import { useState } from 'react';
import { money } from '../../voice';
import type { StatsInfo } from '../../types';
import { clampPercent, format, formatTurns } from './stats-utils';

function ProfileRow({ item, maxCount }: { item: StatsInfo['taskProfile'][number]; maxCount: number }) {
  const barWidth = clampPercent((item.count / maxCount) * 100);
  const failWarn = item.failRate > 0;
  return (
    <li className="stats-profile-row" data-warn={failWarn}>
      <div className="stats-profile-name">
        <span className="stats-profile-type">{item.type}</span>
        <span className="stats-profile-count">{format(item.count)} 次</span>
      </div>
      <div className="stats-profile-bar" aria-hidden="true">
        <span style={{ width: `${barWidth}%` }} />
      </div>
      <div className="stats-profile-metrics">
        <span>
          平均 <b>{formatTurns(item.avgTurns)} 轮</b>
        </span>
        <span>
          均价 <b>{money(item.avgCost)}</b>
        </span>
        <span className="stats-profile-fail" data-warn={failWarn}>
          失败 <b>{format(item.failRate)}%</b>
        </span>
      </div>
    </li>
  );
}

export default function TaskProfileLedger({ profile }: { profile: StatsInfo['taskProfile'] | undefined }) {
  const [expanded, setExpanded] = useState(false);
  const items = profile ?? [];
  const visible = expanded ? items : items.slice(0, 8);
  const rest = items.length - 8;
  const maxCount = Math.max(1, ...items.map((item) => item.count));
  return (
    <section className="stats-panel stats-profile" aria-labelledby="stats-profile-title">
      <header className="stats-panel-head">
        <div className="stats-panel-heading">
          <p className="stats-panel-kicker">分类账</p>
          <h2 id="stats-profile-title" className="stats-panel-title">
            任务画像
          </h2>
          <p className="stats-panel-desc">按任务类型汇总轮数、成本与失败率</p>
        </div>
      </header>
      {items.length === 0 ? (
        <div className="stats-empty">
          <strong>暂无任务画像</strong>
          <span>任务完成后会在这里累积类型、轮数与成本。</span>
        </div>
      ) : (
        <>
          <ul className="stats-profile-list">
            {visible.map((item) => (
              <ProfileRow key={item.type} item={item} maxCount={maxCount} />
            ))}
          </ul>
          {rest > 0 && (
            <div className="stats-expand-wrap">
              <button type="button" className="stats-expand-btn" aria-expanded={expanded} onClick={() => setExpanded((value) => !value)}>
                {expanded ? '收起其余分类' : `展开其余 ${rest} 类`}
              </button>
            </div>
          )}
        </>
      )}
    </section>
  );
}
