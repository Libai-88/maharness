import type { SecurityCenter } from '../../security-types';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';

type Mcp = SecurityCenter['mcp'];
type McpItem = Mcp['items'][number];

function mcpTone(state: string): string {
  if (state === 'connected') return 'border-emerald-500/40 text-emerald-700 dark:text-emerald-400';
  if (state === 'error') return 'border-destructive/40 text-destructive';
  return 'border-amber-500/40 text-amber-600 dark:text-amber-400';
}

function fieldText(value: Record<string, unknown> | null, keys: string[]): string {
  if (!value) return '—';
  for (const key of keys) {
    const item = value[key];
    if (typeof item === 'string' && item) return item;
  }
  return '—';
}

function McpRow({ item }: { item: McpItem }) {
  const policyTools = Object.keys(item.policies ?? {}).length;
  const toolStates = Object.keys(item.toolStates ?? {}).length;
  return (
    <li className="flex flex-col gap-1.5 rounded-lg border border-border/70 bg-card/50 p-3">
      <div className="flex flex-wrap items-center gap-2">
        <span className="font-medium">{item.name}</span>
        <Badge variant="outline">{item.type}</Badge>
        <Badge variant="outline" className={mcpTone(item.state)}>
          {item.state}
        </Badge>
        <span className="text-xs text-muted-foreground">
          暴露 {item.tools} 个工具 · 跳过 {item.skippedTools} · 禁用 {item.disabledTools}
        </span>
      </div>
      <p className="text-xs text-muted-foreground">
        工具级策略 {policyTools} 项 · 工具状态 {toolStates} 项 · 认证 {fieldText(item.auth, ['state', 'status'])} · 健康{' '}
        {fieldText(item.health, ['state', 'status'])}
      </p>
      {item.error ? <p className="text-xs text-destructive break-all">{item.error}</p> : null}
    </li>
  );
}

export default function McpPermissionCard({ mcp }: { mcp: Mcp }) {
  const items = mcp?.items ?? [];
  return (
    <Card className="settings-card" id="security-mcp" data-testid="security-mcp">
      <CardHeader>
        <p className="settings-form-kicker">MCP 连接</p>
        <CardTitle>MCP server 与工具级策略</CardTitle>
        <CardDescription>
          {mcp?.total
            ? `已配置 ${mcp.total} 个 MCP server，其中 ${mcp.connected} 个已连接、${mcp.error} 个异常。连接诊断、熔断与鉴权状态与插件面板同源。`
            : '尚未配置 MCP server。可在 config.json 的 mcp.servers 添加后热重载插件接入；工具级策略与连接诊断会在此汇总。'}
        </CardDescription>
      </CardHeader>
      <CardContent>
        {items.length ? (
          <ul className="flex flex-col gap-2">
            {items.map((item) => (
              <McpRow key={item.name} item={item} />
            ))}
          </ul>
        ) : (
          <p className="text-sm text-muted-foreground">当前没有 MCP server 连接。</p>
        )}
      </CardContent>
    </Card>
  );
}
