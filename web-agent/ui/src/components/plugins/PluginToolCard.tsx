import { RefreshCw } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Spinner } from '@/components/ui/spinner';
import { Switch } from '@/components/ui/switch';
import type { PluginInfo } from '../../types';
import { isPluginRunning, pluginInitial, pluginStatus, type PluginAction } from './plugin-utils';
import PluginStatus from './PluginStatus';

interface Props {
  plugin: PluginInfo;
  ordinal: number;
  busy: boolean;
  onOpen: (id: string) => void;
  onAction: (id: string, action: PluginAction) => void;
}

function PluginFlags({ plugin }: { plugin: PluginInfo }) {
  const running = isPluginRunning(plugin);
  return (
    <div className="plugins-card-flags">
      <Badge variant="outline" className="plugins-meta-badge plugins-version-badge">
        v{plugin.version}
      </Badge>
      {plugin.essential && (
        <Badge variant="secondary" className="plugins-meta-badge">
          核心
        </Badge>
      )}
      {plugin.execution?.mode === 'process' && (
        <Badge variant="secondary" className="plugins-meta-badge">
          进程隔离
        </Badge>
      )}
      {plugin.watched === false ? (
        <Badge variant="secondary" className="plugins-meta-badge">
          内置
        </Badge>
      ) : (
        running && (
          <Badge variant="secondary" className="plugins-meta-badge">
            热重载
          </Badge>
        )
      )}
    </div>
  );
}

function PluginCaps({ caps }: { caps: string[] }) {
  return (
    <div className="plugins-card-caps">
      {caps.length > 0 ? (
        caps.map((cap) => (
          <span className="plugins-cap" key={cap}>
            {cap}
          </span>
        ))
      ) : (
        <span className="plugins-cap plugins-cap-empty">扩展插件</span>
      )}
    </div>
  );
}

function PluginCardActions({
  plugin,
  busy,
  running,
  onAction,
}: {
  plugin: PluginInfo;
  busy: boolean;
  running: boolean;
  onAction: (id: string, action: PluginAction) => void;
}) {
  return (
    <div className="plugins-card-foot">
      <PluginStatus plugin={plugin} />
      <div className="plugins-card-actions">
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          className="plugins-reload"
          title="重新加载"
          aria-label={`重载插件 ${plugin.name}`}
          disabled={busy}
          onClick={() => onAction(plugin.id, 'reload')}
        >
          {busy ? <Spinner aria-hidden="true" /> : <RefreshCw />}
        </Button>
        <Switch
          checked={running}
          disabled={busy}
          aria-label={`${running ? '停用' : '启用'}插件 ${plugin.name}`}
          onCheckedChange={(checked) => onAction(plugin.id, checked ? 'enable' : 'disable')}
        />
      </div>
    </div>
  );
}

export default function PluginToolCard({ plugin, ordinal, busy, onOpen, onAction }: Props) {
  const status = pluginStatus(plugin);
  const running = isPluginRunning(plugin);
  const caps = plugin.caps ?? [];

  return (
    <article className="plugins-card" data-tone={status.tone} data-busy={busy ? 'true' : 'false'}>
      <div className="plugins-card-top">
        <div className="plugins-monogram" data-tone={status.tone} aria-hidden="true">
          <span className="plugins-monogram-letter">{pluginInitial(plugin.name)}</span>
          <span className="plugins-monogram-led" />
        </div>
        <div className="plugins-card-main">
          <div className="plugins-card-headline">
            <Button type="button" variant="link" className="plugins-card-name" onClick={() => onOpen(plugin.id)}>
              {plugin.name}
            </Button>
            <PluginFlags plugin={plugin} />
          </div>
          <PluginCaps caps={caps} />
          {plugin.error && (
            <p className="plugins-card-fault" title={plugin.error}>
              {plugin.error}
            </p>
          )}
        </div>
        <span className="plugins-card-peg" aria-hidden="true">
          <span className="plugins-card-hole" />
          P-{String(ordinal).padStart(2, '0')}
        </span>
      </div>
      <PluginCardActions plugin={plugin} busy={busy} running={running} onAction={onAction} />
    </article>
  );
}
