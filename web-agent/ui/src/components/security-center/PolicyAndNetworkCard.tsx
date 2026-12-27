import { AlertTriangle, ShieldAlert } from 'lucide-react';
import type { SecurityCenter } from '../../security-types';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';

type Rules = SecurityCenter['rules'];

function effectBadge(effect: string): { label: string; className: string } {
  if (effect === 'allow') return { label: '放行', className: 'border-emerald-500/40 text-emerald-700 dark:text-emerald-400' };
  if (effect === 'deny') return { label: '拒绝', className: 'border-destructive/40 text-destructive' };
  return { label: '需审批', className: 'border-amber-500/40 text-amber-600 dark:text-amber-400' };
}

function RuleRows({ rules }: { rules: Rules }) {
  if (!rules?.items?.length) {
    return <p className="text-sm text-muted-foreground">尚未配置策略规则；默认由工具风险与审批声明决定是否询问你。</p>;
  }
  return (
    <div className="overflow-x-auto rounded-lg border border-border/70">
      <table className="w-full min-w-[520px] text-left text-xs">
        <caption className="sr-only">策略规则清单</caption>
        <thead className="bg-secondary/40 text-muted-foreground">
          <tr>
            <th scope="col" className="px-3 py-2 font-medium">
              效果
            </th>
            <th scope="col" className="px-3 py-2 font-medium">
              工具匹配
            </th>
            <th scope="col" className="px-3 py-2 font-medium">
              说明
            </th>
            <th scope="col" className="px-3 py-2 font-medium">
              规则 ID
            </th>
          </tr>
        </thead>
        <tbody>
          {rules.items.map((rule) => {
            const badge = effectBadge(rule.effect);
            return (
              <tr key={rule.id} className="border-t border-border/60">
                <td className="px-3 py-2">
                  <Badge variant="outline" className={badge.className}>
                    {badge.label}
                    {rule.enabled ? '' : '（停用）'}
                  </Badge>
                </td>
                <td className="px-3 py-2 font-mono break-all">{rule.tool}</td>
                <td className="px-3 py-2 text-muted-foreground">
                  {rule.reason || '—'}
                  {rule.argPattern ? <span className="block font-mono">arg: {rule.argPattern}</span> : null}
                  {rule.pathPattern ? <span className="block font-mono">path: {rule.pathPattern}</span> : null}
                </td>
                <td className="px-3 py-2 font-mono break-all text-muted-foreground">{rule.id}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

function PolicyAlerts({ rules }: { rules: Rules }) {
  return (
    <>
      {(rules?.blanketAllow?.length ?? 0) > 0 && (
        <Alert variant="destructive">
          <ShieldAlert />
          <AlertTitle>审批门已被整体放行</AlertTitle>
          <AlertDescription>
            存在对全部工具放行的 allow 规则（{rules.blanketAllow.map((item) => `${item.tool} ← ${item.file}`).join('、')}
            ）。如非本意，请回到「规则与技能」删除。
          </AlertDescription>
        </Alert>
      )}
      {(rules?.errors?.length ?? 0) > 0 && (
        <Alert>
          <AlertTriangle />
          <AlertTitle>策略文件解析告警</AlertTitle>
          <AlertDescription>{rules.errors.join('；')}</AlertDescription>
        </Alert>
      )}
      {rules && !rules.available && <p className="text-xs text-muted-foreground">规则服务未加载，暂时无法读取策略文件。</p>}
    </>
  );
}

export default function PolicyAndNetworkCard({ rules }: { rules: Rules }) {
  const counts = rules?.counts ?? { total: 0, enabled: 0, allow: 0, deny: 0, requireApproval: 0 };
  return (
    <Card className="settings-card">
      <CardHeader>
        <p className="settings-form-kicker">审批与网络策略</p>
        <CardTitle>规则策略</CardTitle>
        <CardDescription>
          策略文件是事实源（可 git 版本化）；共 {counts.total} 条，其中 {counts.enabled}{' '}
          条启用。运行时不变量、工具授权、取消与预算不可被规则覆盖。
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-3">
        <PolicyAlerts rules={rules} />
        {rules?.files?.length ? <p className="text-xs text-muted-foreground break-all">已加载策略文件：{rules.files.join(' · ')}</p> : null}
        <RuleRows rules={rules} />
      </CardContent>
    </Card>
  );
}
