import { money } from '../../voice';
import type { StatsInfo } from '../../types';
import { format } from './stats-utils';

export default function ProcessLedger({ process }: { process: StatsInfo['process'] }) {
  const rows = [
    { label: '执行步骤', value: format(process.steps), desc: 'LLM 调用、工具调用与缓存命中' },
    { label: 'LLM 调用', value: format(process.llmCalls), desc: '实际请求模型次数' },
    { label: '工具调用', value: format(process.toolCalls), desc: 'Agent 执行工具次数' },
  ];
  return (
    <section className="stats-panel stats-process" aria-labelledby="stats-process-title">
      <header className="stats-panel-head">
        <div className="stats-panel-heading">
          <p className="stats-panel-kicker">支出账</p>
          <h2 id="stats-process-title" className="stats-panel-title">
            进程统计
          </h2>
          <p className="stats-panel-desc">进程内累计</p>
        </div>
      </header>
      <div className="stats-process-body">
        <div className="stats-process-hero">
          <span className="stats-process-label">本次成本</span>
          <strong className="stats-process-cost">{money(process.cost)}</strong>
          <p className="stats-process-note">进程内累计，已含缓存折扣</p>
          <p className="stats-process-tokens">
            <span>
              输入 <b>{format(process.tokensIn)}</b>
            </span>
            <span aria-hidden="true">·</span>
            <span>
              输出 <b>{format(process.tokensOut)}</b>
            </span>
          </p>
        </div>
        <div className="stats-process-rows">
          {rows.map((row) => (
            <div className="stats-process-row" key={row.label}>
              <div className="stats-process-row-label">
                <span>{row.label}</span>
                <small>{row.desc}</small>
              </div>
              <span className="stats-process-dots" aria-hidden="true" />
              <span className="stats-process-value">{row.value}</span>
            </div>
          ))}
        </div>
      </div>
    </section>
  );
}
