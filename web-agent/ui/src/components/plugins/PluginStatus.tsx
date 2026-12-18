import type { PluginInfo } from '../../types';
import { pluginStatus } from './plugin-utils';

interface Props {
  plugin: PluginInfo;
  size?: 'sm' | 'md';
}

export default function PluginStatus({ plugin, size = 'sm' }: Props) {
  const status = pluginStatus(plugin);
  return (
    <span className="plugins-status" data-tone={status.tone} data-size={size}>
      <span className="plugins-status-dot" aria-hidden="true" />
      {status.label}
    </span>
  );
}
