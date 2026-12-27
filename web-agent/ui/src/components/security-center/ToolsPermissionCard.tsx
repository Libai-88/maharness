import type { SecurityCenter } from '../../security-types';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';

type Tools = SecurityCenter['tools'];
type ToolItem = Tools['items'][number];

function riskClass(risk: string): string {
  if (risk === 'high') return 'border-destructive/40 text-destructive';
  if (risk === 'medium') return 'border-amber-500/40 text-amber-600 dark:text-amber-400';
  return 'border-emerald-500/40 text-emerald-700 dark:text-emerald-400';
}

function ToolTable({ items }: { items: ToolItem[] }) {
  return (
    <div className="overflow-x-auto rounded-lg border border-border/70">
      <table className="w-full min-w-[620px] text-left text-xs">
        <caption className="sr-only">工具权限列表</caption>
        <thead className="bg-secondary/40 text-muted-foreground">
          <tr>
            <th scope="col" className="px-3 py-2 font-medium">
              工具
            </th>
            <th scope="col" className="px-3 py-2 font-medium">
              风险
            </th>
            <th scope="col" className="px-3 py-2 font-medium">
              审批
            </th>
            <th scope="col" className="px-3 py-2 font-medium">
              副作用
            </th>
            <th scope="col" className="px-3 py-2 font-medium">
              来源插件
            </th>
          </tr>
        </thead>
        <tbody>
          {items.map((tool) => (
            <tr key={`${tool.pluginId}:${tool.name}`} className="border-t border-border/60">
              <td className="px-3 py-2 font-mono break-all">
                {tool.name}
                {tool.shadowedBy ? <span className="ml-1 text-muted-foreground">（被 {tool.shadowedBy} 遮蔽）</span> : null}
              </td>
              <td className="px-3 py-2">
                <Badge variant="outline" className={riskClass(tool.risk)}>
                  {tool.risk}
                </Badge>
              </td>
              <td className="px-3 py-2">{tool.approval || tool.dynamicApproval ? '需审批' : '自动放行'}</td>
              <td className="px-3 py-2 text-muted-foreground">{tool.sideEffect}</td>
              <td className="px-3 py-2 font-mono text-muted-foreground">
                {tool.pluginId} · {tool.domain}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export default function ToolsPermissionCard({ tools }: { tools: Tools }) {
  const items = tools?.items ?? [];
  const focused = items.filter((tool) => !tool.shadowedBy && (tool.risk === 'high' || tool.approval || tool.dynamicApproval));
  return (
    <Card className="settings-card" id="security-tools" data-testid="security-tools">
      <CardHeader>
        <p className="settings-form-kicker">工具权限</p>
        <CardTitle>工具清单与审批边界</CardTitle>
        <CardDescription>
          当前注册 {tools?.total ?? 0} 个工具，其中 {tools?.active ?? 0} 个实际暴露给 Agent；高危 {tools?.highRisk ?? 0} 个、需审批{' '}
          {tools?.approvalRequired ?? 0} 个。带动态审批判定的工具（如按参数判定只读命令）以运行时结论为准。
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-3">
        {focused.length > 0 ? (
          <ToolTable items={focused} />
        ) : (
          <p className="text-sm text-muted-foreground">当前没有高危或需审批的可用工具。</p>
        )}
        <details className="rounded-lg border border-border/70 bg-secondary/15 px-3 py-2">
          <summary className="cursor-pointer select-none text-xs text-muted-foreground">查看全部已注册工具（{items.length}）</summary>
          <div className="pt-3">
            <ToolTable items={items} />
          </div>
        </details>
      </CardContent>
    </Card>
  );
}
