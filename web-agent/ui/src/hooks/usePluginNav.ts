import { useCallback, useEffect, useRef, useState } from 'react';
import { navApi } from '../api';
import { writeViewLocation } from '../app-shell';
import type { PluginInfo, PluginNavItem } from '../types';
import type { MainTab } from '../components/sidebar-tabs';

type Options = {
  plugins: PluginInfo[];
  activeTab: MainTab;
  activeIdRef: { current: string | null };
  setActiveTab: (tab: MainTab) => void;
};

/** 插件贡献的标签页：/api/nav 是唯一来源，插件停用/热重载后标签自动消失。 */
export function usePluginNav({ plugins, activeTab, activeIdRef, setActiveTab }: Options) {
  const [pluginNav, setPluginNav] = useState<PluginNavItem[]>([]);
  // 只有成功取过一次导航，才能把「列表里没有」解读为「插件真的下线了」。
  const navLoaded = useRef(false);

  const refreshNav = useCallback(() => {
    navApi
      .list()
      .then((response) => {
        navLoaded.current = true;
        setPluginNav([...response.items].sort((a, b) => b.order - a.order));
      })
      // 失败时保留上一次已知的导航：宁可让标签短暂陈旧，也不能因一次失败把用户
      // 从插件页踢回会话页。
      .catch(() => undefined);
  }, []);

  useEffect(() => {
    refreshNav();
  }, [refreshNav, plugins]);

  useEffect(() => {
    if (!navLoaded.current) return;
    if (activeTab.startsWith('plugin:') && !pluginNav.some((item) => item.key === activeTab)) {
      setActiveTab('chat');
      writeViewLocation('chat', activeIdRef.current);
    }
  }, [pluginNav, activeTab, activeIdRef, setActiveTab]);

  return { pluginNav, refreshNav, activePluginNav: pluginNav.find((item) => item.key === activeTab) ?? null };
}
