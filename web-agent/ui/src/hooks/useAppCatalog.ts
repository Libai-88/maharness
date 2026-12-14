import { useCallback, useState } from 'react';
import { toast } from 'sonner';
import { modelsApi, pluginsApi, providersApi } from '../api';
import type { ModelInfo, PluginDiagnostic, PluginInfo, ProviderInfo } from '../types';

/** Provider/插件/模型目录：只负责加载与刷新，不参与会话选择。 */
export function useAppCatalog() {
  const [models, setModels] = useState<ModelInfo[]>([]);
  const [plugins, setPlugins] = useState<PluginInfo[]>([]);
  const [pluginDiagnostics, setPluginDiagnostics] = useState<PluginDiagnostic[]>([]);
  const [providers, setProviders] = useState<ProviderInfo[]>([]);

  const load = useCallback(async () => {
    const [nextModels, nextPlugins, nextDiagnostics, nextProviders] = await Promise.all([
      modelsApi.list(),
      pluginsApi.list(),
      pluginsApi.diagnostics(),
      providersApi.list(),
    ]);
    setModels(nextModels);
    setPlugins(nextPlugins);
    setPluginDiagnostics(nextDiagnostics);
    setProviders(nextProviders);
    return { models: nextModels, plugins: nextPlugins, diagnostics: nextDiagnostics, providers: nextProviders };
  }, []);

  const pluginAction = useCallback(async (id: string, action: 'enable' | 'disable' | 'reload' | 'uninstall') => {
    try {
      const result = await pluginsApi.action(id, action);
      const [latest, diagnostics] = await Promise.all([pluginsApi.list(), pluginsApi.diagnostics()]);
      setPlugins(latest);
      setPluginDiagnostics(diagnostics);
      const label = action === 'enable' ? '已启用' : action === 'disable' ? '已停用' : action === 'uninstall' ? '已卸载' : '已重载';
      toast.success(`${label}（${id} · ${result.state}）`);
    } catch (err) {
      const label = action === 'enable' ? '启用' : action === 'disable' ? '停用' : action === 'uninstall' ? '卸载' : '重载';
      toast.error(`插件${label}失败：${err instanceof Error ? err.message : String(err)}`);
    }
  }, []);

  const refreshProviders = useCallback(async () => {
    try {
      setProviders(await providersApi.list());
      setModels(await modelsApi.list());
    } catch (err) {
      toast.error(`刷新 Provider 失败：${err instanceof Error ? err.message : String(err)}`);
    }
  }, []);

  return { models, plugins, pluginDiagnostics, providers, load, pluginAction, refreshProviders };
}
