import { useEffect } from 'react';
import { viewFromLocation, writeViewLocation } from '../app-shell';
import type { MainTab } from '../components/sidebar-tabs';

type Options = {
  activeTab: MainTab;
  settingsOpen: boolean;
  setActiveTab: (tab: MainTab) => void;
  setSettingsOpen: (open: boolean) => void;
  setActiveId: (id: string | null) => void;
  activeIdRef: { current: string | null };
  sessionsRef: { current: { id: string }[] };
};

/** 浏览器前进/后退与 Esc：URL 是视图状态的唯一来源。 */
export function useAppNavigation(options: Options) {
  const { activeTab, settingsOpen, setActiveTab, setSettingsOpen, setActiveId, activeIdRef, sessionsRef } = options;

  useEffect(() => {
    const applyLocation = () => {
      const next = viewFromLocation();
      setSettingsOpen(next.settings);
      setActiveTab(next.tab);
      if (next.tab === 'chat' && next.session && sessionsRef.current.some((session) => session.id === next.session)) {
        setActiveId(next.session);
      }
    };
    const onEscape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return;
      const target = event.target as HTMLElement | null;
      if (target?.closest('input, textarea, select, [contenteditable="true"], [role="dialog"]')) return;
      if (activeTab !== 'chat' || settingsOpen) {
        event.preventDefault();
        setActiveTab('chat');
        setSettingsOpen(false);
        writeViewLocation('chat', activeIdRef.current);
      }
    };
    window.addEventListener('popstate', applyLocation);
    window.addEventListener('keydown', onEscape);
    return () => {
      window.removeEventListener('popstate', applyLocation);
      window.removeEventListener('keydown', onEscape);
    };
  }, [activeTab, settingsOpen, setActiveTab, setSettingsOpen, setActiveId, activeIdRef, sessionsRef]);
}
