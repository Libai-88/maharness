import { money } from '../../voice';
import type { StatsInfo } from '../../types';
import { format, percent } from './stats-utils';

type Cache = StatsInfo['cache'];
type ProviderRow = NonNullable<Cache['l3']['byProvider']>[number];

/** 回收账右上角的省回凭条。 */
export function CacheReceipt({ cache, hasNet }: { cache: Cache; hasNet: boolean }) {
  const l3 = cache.l3;
  return (
    <aside className="stats-receipt" aria-label="省回凭条">
      <p className="stats-receipt-label">省回凭条</p>
      <p className="stats-receipt-kv">
        <span>累计避免的调用</span>
        <b>
          模型 {format(cache.l1.hits)} · 工具 {format(cache.l2.hits)}
        </b>
      </p>
      <p className="stats-receipt-total">
        <span>{hasNet ? '净节省（已扣写入溢价）' : '折合节省'}</span>
        <strong>{money(hasNet ? (l3.netSaved as number) : (cache.savedCost ?? 0))}</strong>
      </p>
      {hasNet && (l3.writePremium ?? 0) > 0 && (
        <p className="stats-receipt-note">
          毛省 {money(l3.grossSaved ?? 0)} · 写入溢价 {money(l3.writePremium ?? 0)}
        </p>
      )}
    </aside>
  );
}

function ledgerRow(row: ProviderRow) {
  const total = row.readTokens + row.writeTokens + row.uncachedTokens;
  const hitRate = total > 0 ? Math.round((row.readTokens / total) * 1000) / 10 : 0;
  return (
    <tr key={`${row.providerId}/${row.modelId}`}>
      <td>
        <b>{row.providerId}</b>
        <span>{row.modelId}</span>
      </td>
      <td>
        {format(row.reportedRequests)} / {format(row.absentRequests)}
      </td>
      <td>{percent(hitRate)}</td>
      <td>{format(row.readTokens)}</td>
      <td>{format(row.writeTokens)}</td>
      <td>{format(row.uncachedTokens)}</td>
      <td>{money(row.writePremiumUsd)}</td>
      <td data-tone={row.netSavedUsd < 0 ? 'warn' : 'good'}>{money(row.netSavedUsd)}</td>
    </tr>
  );
}

/** 按线路（供应商 / 模型）的缓存回收对账表。 */
export function ProviderLedger({ providers }: { providers: ProviderRow[] }) {
  return (
    <details className="stats-cache-providers">
      <summary>
        <span>按线路对账</span>
        <small>{providers.length} 条线路 · 仅统计 provider 回报缓存字段的调用</small>
      </summary>
      <div className="stats-cache-provider-scroll">
        <table className="stats-cache-provider-table">
          <thead>
            <tr>
              <th>线路 / 模型</th>
              <th>请求（有反馈 / 无反馈）</th>
              <th>命中率</th>
              <th>读取 tokens</th>
              <th>写入 tokens</th>
              <th>未命中 tokens</th>
              <th>写入溢价</th>
              <th>净节省</th>
            </tr>
          </thead>
          <tbody>{providers.map(ledgerRow)}</tbody>
        </table>
      </div>
    </details>
  );
}
