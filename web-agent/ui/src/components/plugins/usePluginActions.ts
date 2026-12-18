import { useState } from 'react';
import type { PluginInfo } from '../../types';
import type { PluginAction } from './plugin-utils';

export interface PluginConfirmState {
  text: string;
  onOk: () => void;
}

type OnPluginAction = (id: string, action: PluginAction) => Promise<void> | void;

/** 单插件互斥忙碌态、卸载确认与动作调用，语义与改造前 PluginsView 保持一致。 */
export function usePluginActions(onAction: OnPluginAction, onUninstalled: () => void) {
  const [busy, setBusy] = useState<Record<string, boolean>>({});
  const [confirm, setConfirm] = useState<PluginConfirmState | null>(null);

  const act = async (id: string, action: PluginAction) => {
    if (busy[id]) return;
    setBusy((current) => ({ ...current, [id]: true }));
    try {
      await onAction(id, action);
      if (action === 'uninstall') onUninstalled();
    } finally {
      setBusy((current) => ({ ...current, [id]: false }));
    }
  };

  const requestUninstall = (plugin: PluginInfo) => {
    setConfirm({
      text: `卸载插件「${plugin.name}」？插件目录会一起删掉，不可恢复。`,
      onOk: () => void act(plugin.id, 'uninstall'),
    });
  };

  return { busy, confirm, act, requestUninstall, cancelConfirm: () => setConfirm(null) };
}
