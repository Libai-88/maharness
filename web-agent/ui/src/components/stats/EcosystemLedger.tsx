import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import type { StatsInfo } from '../../types';
import { clampPercent, format, formatBytes, percent, usageTone } from './stats-utils';

type Ecosystem = NonNullable<StatsInfo['ecosystem']>;
type McpServer = NonNullable<Ecosystem['mcp']>[number];

function mcpTone(state: string): 'ok' | 'warn' | 'danger' {
  if (state === 'connected') return 'ok';
  if (state === 'auth-required') return 'warn';
  return 'danger';
}

function EcoReadouts({ ecosystem }: { ecosystem: Ecosystem }) {
  const { plugins, tenant } = ecosystem;
  return (
    <div className="stats-eco-readouts">
      <span className="stats-eco-chip">
        插件{' '}
        <b>
          {plugins.started}/{plugins.total}
        </b>{' '}
        运行
      </span>
      <span className="stats-eco-chip" data-warn={plugins.error > 0}>
        错误 <b>{plugins.error}</b>
      </span>
      <span className="stats-eco-chip">
        热重载 <b>{plugins.watched}</b>
      </span>
      <span className="stats-eco-chip">
        租户 <b>{tenant.id}</b> · 会话 <b>{format(tenant.sessions)}</b>
      </span>
    </div>
  );
}

function StorageMeter({ tenant }: { tenant: Ecosystem['tenant'] }) {
  const max = tenant.maxStorageBytes ?? 0;
  if (max <= 0) return null;
  const used = tenant.storageBytes ?? 0;
  const ratio = clampPercent((used / max) * 100);
  return (
    <div className="stats-storage" data-tone={usageTone(ratio)}>
      <div className="stats-storage-head">
        <span>
          存储 {formatBytes(used)} / {formatBytes(max)}
        </span>
        <b>{percent(ratio)}</b>
      </div>
      <div className="stats-storage-track" role="img" aria-label={`租户存储占用 ${percent(ratio)}`}>
        <span className="stats-storage-fill" style={{ width: `${ratio}%` }} />
      </div>
    </div>
  );
}

function McpTable({ servers }: { servers: McpServer[] }) {
  return (
    <section
      className="stats-mcp-scroll"
      aria-label="MCP server 列表"
      // biome-ignore lint/a11y/noNoninteractiveTabindex: 可滚动 MCP 表格需要键盘聚焦才能横向滚动
      tabIndex={0}
    >
      <table className="stats-mcp-table">
        <caption className="stats-sr-only">MCP server 状态</caption>
        <thead>
          <tr>
            <th scope="col">MCP server</th>
            <th scope="col">状态</th>
            <th scope="col">工具</th>
            <th scope="col" className="stats-mcp-right">
              健康
            </th>
          </tr>
        </thead>
        <tbody>
          {servers.map((server) => (
            <tr key={server.name}>
              <td className="stats-mcp-name">{server.name}</td>
              <td>
                <span className="stats-mcp-state" data-tone={mcpTone(server.state)}>
                  <span className="stats-mcp-state-text">
                    {server.state}
                    {server.auth?.state ? ' · ' : ''}
                  </span>
                  {server.auth?.state ? <span className="stats-mcp-state-text">{server.auth.state}</span> : null}
                </span>
              </td>
              <td className="stats-mcp-num">{format(server.tools)}</td>
              <td className="stats-mcp-health">
                {server.health?.state ?? '—'}
                {server.health?.failures ? ` · ${server.health.failures}` : ''}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
}

export default function EcosystemLedger({ ecosystem }: { ecosystem?: StatsInfo['ecosystem'] }) {
  if (!ecosystem) return null;
  const diagnostics = ecosystem.diagnostics ?? [];
  return (
    <section className="stats-panel stats-ecosystem" aria-labelledby="stats-ecosystem-title">
      <header className="stats-panel-head">
        <div className="stats-panel-heading">
          <p className="stats-panel-kicker">生态底账</p>
          <h2 id="stats-ecosystem-title" className="stats-panel-title">
            生态健康
          </h2>
          <p className="stats-panel-desc">插件、MCP server 与当前租户</p>
        </div>
      </header>
      <div className="stats-ecosystem-body">
        <EcoReadouts ecosystem={ecosystem} />
        <StorageMeter tenant={ecosystem.tenant} />
        {ecosystem.mcp?.length ? <McpTable servers={ecosystem.mcp} /> : null}
        {diagnostics.length > 0 && (
          <Alert variant="destructive" className="stats-diagnostics">
            <AlertTitle>插件诊断</AlertTitle>
            <AlertDescription>{diagnostics.map((item) => item.message).join('；')}</AlertDescription>
          </Alert>
        )}
      </div>
    </section>
  );
}
