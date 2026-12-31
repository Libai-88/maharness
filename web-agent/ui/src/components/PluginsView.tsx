import PluginsHeader from './plugins/PluginsHeader';
import PluginToolbar from './plugins/PluginToolbar';
import PluginDiagnostics from './plugins/PluginDiagnostics';
import PluginGroup from './plugins/PluginGroup';
import PluginsEmpty from './plugins/PluginsEmpty';
import PluginOpenEcosystemSection from './plugins/PluginOpenEcosystemSection';
import PluginSheet from './plugins/PluginSheet';
import PluginConfirm from './plugins/PluginConfirm';
import { isPluginRunning, type PluginAction } from './plugins/plugin-utils';
import { usePluginCatalog } from './plugins/usePluginCatalog';
import { usePluginActions } from './plugins/usePluginActions';
import { pluginsApi } from '../api';
import type { PluginDiagnostic, PluginInfo } from '../types';
import { ScrollArea } from '@/components/ui/scroll-area';
import { useState } from 'react';
import { toast } from 'sonner';
import './plugins/plugins-theme.css';

interface Props {
  plugins: PluginInfo[];
  diagnostics: PluginDiagnostic[];
  onAction: (id: string, action: PluginAction) => Promise<void> | void;
}

function PluginGroupList({
  catalog,
  ordinalOf,
  busy,
  onOpen,
  onAction,
}: {
  catalog: ReturnType<typeof usePluginCatalog>;
  ordinalOf: (id: string) => number;
  busy: Record<string, boolean>;
  onOpen: (id: string | null) => void;
  onAction: (id: string, action: PluginAction) => void;
}) {
  return (
    <>
      {catalog.running.length > 0 && (
        <PluginGroup
          title="运行中"
          tone="running"
          items={catalog.running}
          ordinalOf={ordinalOf}
          busy={busy}
          onOpen={onOpen}
          onAction={onAction}
        />
      )}
      {catalog.stopped.length > 0 && (
        <PluginGroup
          title="已停止"
          tone="stopped"
          items={catalog.stopped}
          ordinalOf={ordinalOf}
          busy={busy}
          onOpen={onOpen}
          onAction={onAction}
        />
      )}
      {catalog.filtered.length === 0 && (
        <PluginsEmpty keyword={catalog.keyword ? catalog.query.trim() : ''} onClear={catalog.clearSearch} />
      )}
    </>
  );
}

export default function PluginsView({ plugins, diagnostics, onAction }: Props) {
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const catalog = usePluginCatalog(plugins);
  const { busy, confirm, act, requestUninstall, cancelConfirm } = usePluginActions(onAction, () => setSelectedId(null));
  const selected = plugins.find((plugin) => plugin.id === selectedId) ?? null;
  const runningCount = plugins.filter(isPluginRunning).length;
  const ordinalOf = (id: string) => catalog.ordinals.get(id) ?? 0;

  return (
    <ScrollArea className="plugins-hub min-h-0 flex-1">
      <div className="plugins-scroll">
        <PluginsHeader total={plugins.length} running={runningCount} attention={catalog.issueCount} />
        <PluginToolbar
          query={catalog.query}
          keyword={catalog.keyword}
          matchedCount={catalog.filtered.length}
          searchRef={catalog.searchRef}
          onQueryChange={catalog.setQuery}
          onClear={catalog.clearSearch}
        />
        <PluginDiagnostics diagnostics={diagnostics} />
        <PluginGroupList
          catalog={catalog}
          ordinalOf={ordinalOf}
          busy={busy}
          onOpen={setSelectedId}
          onAction={(id, action) => void act(id, action)}
        />
        <PluginOpenEcosystemSection />
      </div>
      <PluginSheet
        selected={selected}
        busy={selected ? !!busy[selected.id] : false}
        onOpenChange={(open) => {
          if (!open) setSelectedId(null);
        }}
        onAction={(id, action) => void act(id, action)}
        onOpenDirectory={(id) => void pluginsApi.open(id).catch((error) => toast.error(String(error)))}
        onRequestUninstall={requestUninstall}
      />
      <PluginConfirm
        confirm={confirm}
        onCancel={cancelConfirm}
        onConfirm={() => {
          confirm?.onOk();
          cancelConfirm();
        }}
      />
    </ScrollArea>
  );
}
