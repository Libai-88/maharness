import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { PluginInfo } from '../../types';
import { isPluginRunning, pluginNeedsAttention } from './plugin-utils';

/** 插件目录的本地搜索、分组、原列表挂位号与 `/` 快捷键，不发起任何网络请求。 */
export function usePluginCatalog(plugins: PluginInfo[]) {
  const [query, setQuery] = useState('');
  const searchRef = useRef<HTMLInputElement>(null);
  const keyword = query.trim().toLowerCase();

  const filtered = useMemo(
    () =>
      plugins.filter(
        (plugin) =>
          !keyword ||
          [plugin.name, plugin.id, plugin.error, ...(plugin.caps ?? [])].some((value) => value?.toLowerCase().includes(keyword)),
      ),
    [plugins, keyword],
  );

  const running = useMemo(() => filtered.filter(isPluginRunning), [filtered]);
  const stopped = useMemo(() => filtered.filter((plugin) => !isPluginRunning(plugin)), [filtered]);
  const ordinals = useMemo(() => new Map(plugins.map((plugin, index) => [plugin.id, index + 1])), [plugins]);
  const issueCount = useMemo(() => plugins.filter(pluginNeedsAttention).length, [plugins]);

  const clearSearch = useCallback(() => {
    setQuery('');
    searchRef.current?.focus();
  }, []);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== '/' || event.metaKey || event.ctrlKey || event.altKey) return;
      if (document.querySelector('[role="dialog"], [role="alertdialog"]')) return;
      const target = event.target as HTMLElement | null;
      if (target?.isContentEditable || (target && ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName))) return;
      event.preventDefault();
      searchRef.current?.focus();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  return {
    query,
    setQuery,
    keyword,
    searchRef,
    filtered,
    running,
    stopped,
    ordinals,
    issueCount,
    clearSearch,
  };
}
