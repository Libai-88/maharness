import type { SecurityCenter } from '../../security-types';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';

type Plugins = SecurityCenter['plugins'];
type PluginItem = Plugins['items'][number];

function pluginStateClass(state: string): string {
  if (state === 'started') return 'border-emerald-500/40 text-emerald-700 dark:text-emerald-400';
  if (state === 'error') return 'border-destructive/40 text-destructive';
  return 'border-border text-muted-foreground';
}

function RuntimePermissions({ plugin }: { plugin: PluginItem }) {
  const runtime = plugin.permissions;
  if (!runtime) return <span className="text-muted-foreground">未声明运行时边界（trusted 兼容模式）</span>;
  const allowlist = runtime.networkAllowlist?.length ? `（白名单 ${runtime.networkAllowlist.join('、')}）` : '';
  return (
    <span className="flex flex-wrap gap-x-3 gap-y-1">
      <span>文件系统：{runtime.filesystem}</span>
      <span>
        网络：{runtime.network}
        {allowlist}
      </span>
      <span>子进程：{runtime.process ? '允许' : '禁止'}</span>
    </span>
  );
}

function PluginRow({ plugin }: { plugin: PluginItem }) {
  return (
    <li className="flex flex-col gap-1.5 rounded-lg border border-border/70 bg-card/50 p-3">
      <div className="flex flex-wrap items-center gap-2">
        <span className="font-medium">{plugin.name}</span>
        <span className="font-mono text-xs text-muted-foreground">
          {plugin.id}@{plugin.version}
        </span>
        <Badge variant="outline" className={pluginStateClass(plugin.state)}>
          {plugin.state}
        </Badge>
        <Badge variant="outline">{plugin.execution === 'process' ? '独立进程' : '宿主进程内'}</Badge>
        {plugin.essential ? <Badge variant="secondary">核心必要</Badge> : null}
        {plugin.watched ? <Badge variant="outline">目录监听</Badge> : null}
      </div>
      <p className="text-xs text-muted-foreground">
        声明能力上限 {plugin.declaredCapabilities} 项 · <RuntimePermissions plugin={plugin} />
      </p>
      {plugin.error ? <p className="text-xs text-destructive break-all">{plugin.error}</p> : null}
    </li>
  );
}

export default function PluginsPermissionCard({ plugins }: { plugins: Plugins }) {
  const items = plugins?.items ?? [];
  return (
    <Card className="settings-card" id="security-plugins" data-testid="security-plugins">
      <CardHeader>
        <p className="settings-form-kicker">插件运行时</p>
        <CardTitle>插件权限与执行边界</CardTitle>
        <CardDescription>
          共 {plugins?.total ?? 0} 个插件，{plugins?.started ?? 0} 个运行中、{plugins?.error ?? 0} 个异常。插件 manifest
          声明的运行时边界（文件系统 / 网络 / 子进程）会由加载器在启动前审查，越界直接拒绝。
        </CardDescription>
      </CardHeader>
      <CardContent>
        {items.length ? (
          <ul className="flex flex-col gap-2">
            {items.map((plugin) => (
              <PluginRow key={plugin.id} plugin={plugin} />
            ))}
          </ul>
        ) : (
          <p className="text-sm text-muted-foreground">尚未加载任何插件。</p>
        )}
      </CardContent>
    </Card>
  );
}
