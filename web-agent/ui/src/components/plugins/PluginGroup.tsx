import type { PluginInfo } from '../../types';
import type { PluginAction } from './plugin-utils';
import PluginToolCard from './PluginToolCard';

interface Props {
  title: '运行中' | '已停止';
  tone: 'running' | 'stopped';
  items: PluginInfo[];
  ordinalOf: (id: string) => number;
  busy: Record<string, boolean>;
  onOpen: (id: string) => void;
  onAction: (id: string, action: PluginAction) => void;
}

export default function PluginGroup({ title, tone, items, ordinalOf, busy, onOpen, onAction }: Props) {
  const headingId = `plugins-group-${tone}-title`;
  return (
    <section className="plugins-group" data-group={tone} aria-labelledby={headingId}>
      <div className="plugins-group-head">
        <span className="plugins-group-dot" aria-hidden="true" />
        <h2 id={headingId} className="plugins-group-title">
          {title}
        </h2>
        <span className="plugins-group-count" aria-hidden="true">
          {items.length}
        </span>
        <span className="plugins-group-rail" aria-hidden="true" />
      </div>
      <div className="plugins-wall">
        {items.map((plugin) => (
          <PluginToolCard
            key={plugin.id}
            plugin={plugin}
            ordinal={ordinalOf(plugin.id)}
            busy={!!busy[plugin.id]}
            onOpen={onOpen}
            onAction={onAction}
          />
        ))}
      </div>
    </section>
  );
}
