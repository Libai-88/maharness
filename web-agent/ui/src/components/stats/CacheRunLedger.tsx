import type { CacheL3RunRow } from '../../cache-types';
import { money } from '../../voice';
import { format } from './stats-utils';

function signedMoney(value: number): string {
  if (value < 0) return `-${money(Math.abs(value))}`;
  return money(value);
}

/** 按运行下钻净节省：近 10 条有缓存账本的运行。 */
export default function CacheRunLedger({ runs }: { runs: CacheL3RunRow[] }) {
  if (!runs.length) return null;
  return (
    <details className="stats-cache-providers stats-run-ledger" open>
      <summary>
        <span>按运行下钻</span>
        <small>{runs.length} 条运行 · 按净节省排序（已扣写入溢价）</small>
      </summary>
      <div className="stats-cache-provider-scroll">
        <table className="stats-cache-provider-table stats-run-table">
          <thead>
            <tr>
              <th>运行 / 线路</th>
              <th>反馈（有 / 无）</th>
              <th>命中 tokens</th>
              <th>写入 tokens</th>
              <th>写入溢价</th>
              <th>净节省</th>
            </tr>
          </thead>
          <tbody>
            {runs.map((run) => (
              <tr key={run.runId}>
                <td>
                  <b title={run.objective}>{run.objective || run.runId.slice(0, 8)}</b>
                  <span>
                    {run.providerId}/{run.model} · {run.runId.slice(0, 8)}
                  </span>
                </td>
                <td>
                  {format(run.cacheFeedback.reported)} / {format(run.cacheFeedback.absent)}
                </td>
                <td>{format(run.tokensCached)}</td>
                <td>{format(run.cacheWriteTokens)}</td>
                <td>{money(run.cacheWritePremium)}</td>
                <td data-tone={run.cacheNetSaved < 0 ? 'warn' : 'good'}>{signedMoney(run.cacheNetSaved)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </details>
  );
}
