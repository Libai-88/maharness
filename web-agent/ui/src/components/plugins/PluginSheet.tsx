import { FolderOpen, RefreshCw } from 'lucide-react';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { ScrollArea } from '@/components/ui/scroll-area';
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from '@/components/ui/sheet';
import { Spinner } from '@/components/ui/spinner';
import type { PluginInfo } from '../../types';
import { isPluginRunning, pluginInitial, pluginStatus, type PluginAction } from './plugin-utils';
import PluginExtras from './PluginExtras';
import PluginStatus from './PluginStatus';

interface Props {
  selected: PluginInfo | null;
  busy: boolean;
  onOpenChange: (open: boolean) => void;
  onAction: (id: string, action: PluginAction) => void;
  onOpenDirectory: (id: string) => void;
  onRequestUninstall: (plugin: PluginInfo) => void;
}

interface HeroProps {
  plugin: PluginInfo;
  busy: boolean;
  onAction: (id: string, action: PluginAction) => void;
  onOpenDirectory: (id: string) => void;
  onRequestUninstall: (plugin: PluginInfo) => void;
}

function PluginHeroActions({ plugin, busy, onAction, onOpenDirectory, onRequestUninstall }: HeroProps) {
  const running = isPluginRunning(plugin);
  return (
    <div className="plugins-sheet-actions">
      <Button
        type="button"
        variant="outline"
        size="sm"
        className="plugins-action"
        disabled={busy}
        onClick={() => onAction(plugin.id, 'reload')}
      >
        {busy ? <Spinner aria-hidden="true" /> : <RefreshCw />}
        重载
      </Button>
      <Button type="button" variant="outline" size="sm" className="plugins-action" onClick={() => onOpenDirectory(plugin.id)}>
        <FolderOpen />
        打开目录
      </Button>
      <Button
        type="button"
        variant="outline"
        size="sm"
        className="plugins-action"
        disabled={busy}
        onClick={() => onAction(plugin.id, running ? 'disable' : 'enable')}
      >
        {running ? '停用' : '启用'}
      </Button>
      {!plugin.essential && (
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="plugins-action plugins-uninstall"
          disabled={busy}
          onClick={() => onRequestUninstall(plugin)}
        >
          卸载
        </Button>
      )}
    </div>
  );
}

function PluginHero({ plugin, busy, onAction, onOpenDirectory, onRequestUninstall }: HeroProps) {
  const status = pluginStatus(plugin);
  const execution = plugin.execution;
  return (
    <div className="plugins-sheet-hero">
      <div className="plugins-sheet-identity">
        <div className="plugins-monogram plugins-monogram-lg" data-tone={status.tone} aria-hidden="true">
          <span className="plugins-monogram-letter">{pluginInitial(plugin.name)}</span>
          <span className="plugins-monogram-led" />
        </div>
        <div className="plugins-sheet-flags">
          <PluginStatus plugin={plugin} size="md" />
          {execution?.mode === 'process' && (
            <Badge variant="outline" className="plugins-meta-badge">
              子进程 · {execution.memoryMb ?? 256}MB · {Math.round((execution.timeoutMs ?? 30000) / 1000)}s
            </Badge>
          )}
          {plugin.circuitBreaker && plugin.circuitBreaker.failures > 0 && (
            <Badge variant="outline" className="plugins-meta-badge">
              连续失败 {plugin.circuitBreaker.failures} 次
            </Badge>
          )}
        </div>
      </div>
      <PluginHeroActions
        plugin={plugin}
        busy={busy}
        onAction={onAction}
        onOpenDirectory={onOpenDirectory}
        onRequestUninstall={onRequestUninstall}
      />
    </div>
  );
}

function PluginAlerts({ plugin }: { plugin: PluginInfo }) {
  return (
    <>
      {plugin.error && (
        <Alert variant="destructive" className="plugins-note plugins-note-error">
          <AlertTitle>插件错误</AlertTitle>
          <AlertDescription>
            {plugin.error}
            {plugin.circuitBreaker && plugin.circuitBreaker.failures >= 3 && <p>已进入熔断态，系统将在 60 秒后自动重试。</p>}
          </AlertDescription>
        </Alert>
      )}
      {plugin.fixSuggestion && (
        <Alert className="plugins-note plugins-note-fix">
          <AlertTitle>修复建议</AlertTitle>
          <AlertDescription>{plugin.fixSuggestion}</AlertDescription>
        </Alert>
      )}
    </>
  );
}

function PluginManifest({ plugin }: { plugin: PluginInfo }) {
  const rows: [string, string][] = [
    ['id', plugin.id],
    ['state', plugin.state],
    ['caps', plugin.caps?.join(', ') || '—'],
    ['enabled', String(isPluginRunning(plugin))],
  ];
  return (
    <section className="plugins-manifest-card" aria-labelledby="plugins-manifest-title">
      <h3 id="plugins-manifest-title" className="plugins-section-title">
        Manifest
      </h3>
      <dl className="plugins-manifest">
        {rows.map(([key, value]) => (
          <div className="plugins-manifest-row" key={key}>
            <dt>{key}</dt>
            <dd>{value}</dd>
          </div>
        ))}
      </dl>
    </section>
  );
}

export default function PluginSheet({ selected, busy, onOpenChange, onAction, onOpenDirectory, onRequestUninstall }: Props) {
  const heroProps = selected ? { plugin: selected, busy, onAction, onOpenDirectory, onRequestUninstall } : null;
  return (
    <Sheet open={selected !== null} onOpenChange={onOpenChange}>
      <SheetContent className="plugins-hub plugins-sheet w-full sm:max-w-xl">
        <SheetHeader className="plugins-sheet-head">
          <p className="plugins-eyebrow" aria-hidden="true">
            插件档案
          </p>
          <SheetTitle className="plugins-sheet-title">{selected?.name ?? '插件详情'}</SheetTitle>
          <SheetDescription className="plugins-sheet-desc">
            {selected ? `v${selected.version} · ${selected.id}` : '插件状态与配置'}
          </SheetDescription>
        </SheetHeader>
        {selected && heroProps && (
          <>
            <PluginHero {...heroProps} />
            <ScrollArea className="plugins-sheet-scroll min-h-0 flex-1">
              <div className="plugins-sheet-body">
                <PluginAlerts plugin={selected} />
                <PluginManifest plugin={selected} />
                <PluginExtras key={selected.id} pluginId={selected.id} />
              </div>
            </ScrollArea>
          </>
        )}
      </SheetContent>
    </Sheet>
  );
}
