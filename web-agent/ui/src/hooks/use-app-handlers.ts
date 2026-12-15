import { useCallback } from 'react';
import type { Dispatch, SetStateAction } from 'react';
import { sessionApi } from '../api';
import { writeViewLocation } from '../app-shell';
import { toast } from 'sonner';
import type { ChatMessage } from '../types';
import type { MainTab } from '../components/sidebar-tabs';

interface AppHandlersDeps {
  activeId: string | null;
  activeIdRef: { current: string | null };
  settingsOpen: boolean;
  setSettingsOpen: (open: boolean) => void;
  setActiveTab: (tab: MainTab) => void;
  setMessages: Dispatch<SetStateAction<ChatMessage[]>>;
  refreshSessionPage: () => Promise<unknown>;
}

/* 应用级小回调：路由写回、设置开关、标签切换、角色移交、系统消息。 */
export function useAppHandlers(deps: AppHandlersDeps) {
  const { activeId, activeIdRef, settingsOpen, setSettingsOpen, setActiveTab, setMessages, refreshSessionPage } = deps;

  const handleRoleReset = useCallback(async () => {
    if (!activeId) return;
    try {
      await sessionApi.update(activeId, { role: '' });
      await refreshSessionPage();
      toast.success('会话已交回主代理');
    } catch (err) {
      toast.error(`移交失败：${err instanceof Error ? err.message : String(err)}`);
    }
  }, [activeId, refreshSessionPage]);

  const setSettingsOpenWithRoute = useCallback(
    (open: boolean) => {
      setSettingsOpen(open);
      setActiveTab('chat');
      writeViewLocation(open ? 'settings' : 'chat', activeIdRef.current);
    },
    [setSettingsOpen, setActiveTab, activeIdRef],
  );

  const toggleSettings = useCallback(() => setSettingsOpenWithRoute(!settingsOpen), [setSettingsOpenWithRoute, settingsOpen]);

  const onTab = useCallback(
    (tab: MainTab) => {
      setActiveTab(tab);
      setSettingsOpen(false);
      writeViewLocation(tab, activeIdRef.current);
    },
    [setActiveTab, setSettingsOpen, activeIdRef],
  );

  const pushSystem = useCallback(
    (content: string) => {
      setMessages((prev: ChatMessage[]) => [...prev, { id: `sys-${Date.now()}`, role: 'system', content, ts: Date.now() }]);
    },
    [setMessages],
  );

  const removeMessage = useCallback(
    (id: string) => {
      setMessages((prev: ChatMessage[]) => prev.filter((message) => message.id !== id));
    },
    [setMessages],
  );

  return { handleRoleReset, setSettingsOpenWithRoute, toggleSettings, onTab, pushSystem, removeMessage };
}
