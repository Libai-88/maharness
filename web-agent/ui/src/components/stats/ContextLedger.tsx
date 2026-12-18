import { useState } from 'react';
import { money } from '../../voice';
import type { StatsInfo } from '../../types';
import { clampPercent, format, percent, usageTone } from './stats-utils';

type SessionStat = StatsInfo['context']['perSession'][number];
type Quality = StatsInfo['context']['quality'];

function sortSessions(list: SessionStat[] | undefined): SessionStat[] {
  return [...(list ?? [])].sort((a, b) => {
    if (a.truncated !== b.truncated) return a.truncated ? -1 : 1;
    return (b.contextUsage ?? 0) - (a.contextUsage ?? 0);
  });
}

function SessionRow({ session }: { session: SessionStat }) {
  const usage = session.contextUsage ?? 0;
  const tone = usageTone(usage);
  const title = session.title || '未命名会话';
  const truncated = session.truncated || (session.truncations ?? 0) > 0;
  return (
    <li className="stats-context-row" data-tone={tone}>
      <div className="stats-context-top">
        <span className="stats-context-name" title={title}>
          {title}
        </span>
        <span className="stats-context-mode">{session.mode}</span>
        <span className="stats-context-cost">{money(session.cost)}</span>
      </div>
      <div className="stats-context-meter" role="img" aria-label={`${title} 上下文估算占用 ${percent(usage)}`}>
        <span className="stats-context-fill" style={{ width: `${clampPercent(usage)}%` }} />
      </div>
      <div className="stats-context-meta">
        <span className="stats-context-usage">估算占用 {percent(usage)}</span>
        <span>
          估算 {format(session.estimatedTokens)} / 预算 {format(session.contextBudget)}
        </span>
        {truncated && <span className="stats-context-trunc">截断 {format(session.truncations)} 次</span>}
      </div>
    </li>
  );
}

function ContextSessionsPanel({ context }: { context: StatsInfo['context'] | undefined }) {
  const [expanded, setExpanded] = useState(false);
  const sessions = sortSessions(context?.perSession);
  const visible = expanded ? sessions : sessions.slice(0, 5);
  const rest = sessions.length - 5;
  return (
    <section className="stats-panel stats-context-sessions" aria-labelledby="stats-context-sessions-title">
      <header className="stats-panel-head">
        <div className="stats-panel-heading">
          <p className="stats-panel-kicker">上下文账 · 会话</p>
          <h2 id="stats-context-sessions-title" className="stats-panel-title">
            会话上下文余量
          </h2>
          <p className="stats-panel-desc">按估算占用排序，已截断会话优先。</p>
        </div>
      </header>
      {sessions.length === 0 ? (
        <div className="stats-empty">
          <strong>暂无会话上下文记录</strong>
          <span>有对话后，这里会显示每个会话的估算占用与预算。</span>
        </div>
      ) : (
        <>
          <ul className="stats-context-list">
            {visible.map((session) => (
              <SessionRow key={session.id} session={session} />
            ))}
          </ul>
          {rest > 0 && (
            <div className="stats-expand-wrap">
              <button type="button" className="stats-expand-btn" aria-expanded={expanded} onClick={() => setExpanded((value) => !value)}>
                {expanded ? '收起其余会话' : `展开其余 ${rest} 条`}
              </button>
            </div>
          )}
        </>
      )}
    </section>
  );
}

function qualityCells(quality: Quality | undefined) {
  if (!quality) return [];
  return [
    { code: '01', label: '上下文注入', value: format(quality.injections), note: '按需注入次数', warn: false },
    { code: '02', label: '摘要压缩', value: format(quality.compactions), note: '早期历史摘要压缩', warn: false },
    {
      code: '03',
      label: '截断',
      value: format(quality.truncations),
      note: '超预算时丢弃早期消息',
      warn: (quality.truncations ?? 0) > 0,
    },
    { code: '04', label: '模型路由', value: format(quality.modelRoutes), note: '按任务复杂度切换模型', warn: false },
    { code: '05', label: '思考预算降级', value: format(quality.reasoningHints), note: '超限时注入收敛提示', warn: false },
    {
      code: '06',
      label: '工具面',
      value: format(quality.toolDefinitions),
      note: `描述与参数约 ${format(quality.toolDefBytes)} B`,
      warn: false,
    },
  ];
}

function ContextQualityPanel({ quality }: { quality: Quality | undefined }) {
  const cells = qualityCells(quality);
  return (
    <section className="stats-panel stats-context-quality" aria-labelledby="stats-context-quality-title">
      <header className="stats-panel-head">
        <div className="stats-panel-heading">
          <p className="stats-panel-kicker">上下文账 · 质量</p>
          <h2 id="stats-context-quality-title" className="stats-panel-title">
            上下文质量
          </h2>
          <p className="stats-panel-desc">上下文管理与工具面诊断</p>
        </div>
      </header>
      {cells.length === 0 ? (
        <div className="stats-empty">
          <strong>暂无上下文质量记录</strong>
        </div>
      ) : (
        <ol className="stats-quality-board">
          {cells.map((cell) => (
            <li className="stats-quality-cell" key={cell.code} data-warn={cell.warn}>
              <div className="stats-quality-top">
                <span className="stats-quality-code" aria-hidden="true">
                  {cell.code}
                </span>
                <span className="stats-quality-label">{cell.label}</span>
              </div>
              <strong className="stats-quality-value">{cell.value}</strong>
              <p className="stats-quality-note">{cell.note}</p>
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}

export default function ContextLedger({ context }: { context: StatsInfo['context'] | undefined }) {
  return (
    <div className="stats-pair">
      <ContextSessionsPanel context={context} />
      <ContextQualityPanel quality={context?.quality} />
    </div>
  );
}
