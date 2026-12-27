import { KeyRound, Puzzle, ScrollText, Server, ShieldCheck, Wrench } from 'lucide-react';
import type { SecurityCenter } from '../../security-types';
import { Badge } from '@/components/ui/badge';

type Tone = 'ok' | 'warn' | 'danger';

function toneClass(tone: Tone): string {
  if (tone === 'danger') return 'border-destructive/40 text-destructive';
  if (tone === 'warn') return 'border-amber-500/40 text-amber-600 dark:text-amber-400';
  return 'border-emerald-500/30 text-emerald-700 dark:text-emerald-400';
}

function StatTile({
  icon,
  label,
  value,
  detail,
  tone = 'ok',
}: {
  icon: React.ReactNode;
  label: string;
  value: string;
  detail: string;
  tone?: Tone;
}) {
  return (
    <div className="flex min-w-0 flex-col gap-2 rounded-xl border border-border/70 bg-card/60 p-3.5">
      <div className="flex items-center justify-between gap-2">
        <span className="flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
          {icon}
          {label}
        </span>
        <Badge variant="outline" className={toneClass(tone)}>
          {tone === 'ok' ? '正常' : tone === 'warn' ? '关注' : '风险'}
        </Badge>
      </div>
      <p className="text-xl font-semibold tabular-nums tracking-tight">{value}</p>
      <p className="text-xs leading-relaxed text-muted-foreground">{detail}</p>
    </div>
  );
}

function ToolsTile({ tools }: { tools: SecurityCenter['tools'] }) {
  return (
    <StatTile
      icon={<Wrench className="size-3.5" aria-hidden="true" />}
      label="工具权限"
      value={`${tools?.active ?? 0} 个可用`}
      detail={`高危 ${tools?.highRisk ?? 0} · 需审批 ${tools?.approvalRequired ?? 0} · 被遮蔽 ${tools?.shadowed ?? 0}`}
      tone={(tools?.highRisk ?? 0) > 0 ? 'warn' : 'ok'}
    />
  );
}

function PluginsTile({ plugins }: { plugins: SecurityCenter['plugins'] }) {
  const errors = plugins?.error ?? 0;
  return (
    <StatTile
      icon={<Puzzle className="size-3.5" aria-hidden="true" />}
      label="插件运行时"
      value={`${plugins?.started ?? 0} / ${plugins?.total ?? 0} 已启动`}
      detail={errors > 0 ? `${errors} 个插件异常，请检查错误信息` : '已加载插件运行正常'}
      tone={errors > 0 ? 'danger' : 'ok'}
    />
  );
}

function McpTile({ mcp }: { mcp: SecurityCenter['mcp'] }) {
  const errors = mcp?.error ?? 0;
  return (
    <StatTile
      icon={<Server className="size-3.5" aria-hidden="true" />}
      label="MCP 连接"
      value={mcp?.total ? `${mcp.connected} / ${mcp.total} 已连接` : '未配置'}
      detail={mcp?.total ? `${errors} 个异常 · 工具级策略随连接生效` : '在 config.json 的 mcp.servers 添加后热重载'}
      tone={errors > 0 ? 'danger' : 'ok'}
    />
  );
}

function RulesTile({ rules }: { rules: SecurityCenter['rules'] }) {
  const counts = rules?.counts;
  const ruleCount = (counts?.allow ?? 0) + (counts?.deny ?? 0) + (counts?.requireApproval ?? 0);
  const ruleTone: Tone = (rules?.blanketAllow?.length ?? 0) > 0 ? 'danger' : (rules?.errors?.length ?? 0) > 0 ? 'warn' : 'ok';
  return (
    <StatTile
      icon={<ShieldCheck className="size-3.5" aria-hidden="true" />}
      label="规则与审批"
      value={`${ruleCount} 条生效`}
      detail={`放行 ${counts?.allow ?? 0} · 拒绝 ${counts?.deny ?? 0} · 需审批 ${counts?.requireApproval ?? 0}`}
      tone={ruleTone}
    />
  );
}

function SecretsTile({ secrets }: { secrets: SecurityCenter['secrets'] }) {
  const vault = secrets?.vault ?? { available: false, entries: [], error: null };
  const providers = secrets?.providerCredentials ?? [];
  const providerKeys = providers.filter((item) => item.hasKey).length;
  const healthy = vault.available && !providers.some((item) => item.keyBroken);
  return (
    <StatTile
      icon={<KeyRound className="size-3.5" aria-hidden="true" />}
      label="密钥与凭据"
      value={`${providerKeys + vault.entries.length} 份受管`}
      detail={`Provider ${providerKeys} 份 · 保管库 ${vault.entries.length} 个引用${vault.available ? '' : '（不可用）'}`}
      tone={healthy ? 'ok' : 'warn'}
    />
  );
}

function AuditTile({ audit }: { audit: SecurityCenter['audit'] }) {
  const denied = audit?.byOutcome?.denied ?? 0;
  return (
    <StatTile
      icon={<ScrollText className="size-3.5" aria-hidden="true" />}
      label="授权审计"
      value={`${audit?.total ?? 0} 条`}
      detail={`24 小时新增 ${audit?.last24h ?? 0} · 拒绝 ${denied} · 断连 ${audit?.byOutcome?.disconnected ?? 0}`}
      tone={denied > 0 ? 'warn' : 'ok'}
    />
  );
}

function NetworkBar({ network }: { network: SecurityCenter['network'] }) {
  const networkRisk = network?.browserAllowPrivate || network?.mcpRegistryAllowPrivate;
  return (
    <div className="rounded-xl border border-border/70 bg-card/60 p-3.5 sm:col-span-2 xl:col-span-3">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-xs text-muted-foreground">
        <span className="font-medium text-foreground">网络边界</span>
        <span>
          浏览器私网访问：<strong>{network?.browserAllowPrivate ? '允许' : '拒绝'}</strong>
        </span>
        <span>
          MCP Registry 私网：<strong>{network?.mcpRegistryAllowPrivate ? '允许' : '拒绝'}</strong>
        </span>
        <span>
          允许私网的 MCP server：
          <strong>{network?.mcpAllowPrivateServers?.length ? network.mcpAllowPrivateServers.join('、') : '无'}</strong>
        </span>
        <Badge variant="outline" className={toneClass(networkRisk ? 'warn' : 'ok')}>
          {networkRisk ? '已放开私网边界' : '默认公网边界'}
        </Badge>
      </div>
    </div>
  );
}

export default function PermissionOverview({ center }: { center: SecurityCenter }) {
  return (
    <section className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3" aria-label="权限总览">
      <ToolsTile tools={center.tools} />
      <PluginsTile plugins={center.plugins} />
      <McpTile mcp={center.mcp} />
      <RulesTile rules={center.rules} />
      <SecretsTile secrets={center.secrets} />
      <AuditTile audit={center.audit} />
      <NetworkBar network={center.network} />
    </section>
  );
}
