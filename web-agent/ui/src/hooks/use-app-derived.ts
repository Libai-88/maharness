import { useMemo } from 'react';
import { collectMembers } from '../replay';
import { sessionChrome } from '../app-chrome';
import { toolActivityLabel, type ChatMessage } from '../types';

type ChromeArgs = Parameters<typeof sessionChrome>;

interface ProviderRow {
  id: string;
  label: string;
  health?: { authFailed?: boolean; lastError?: string };
}

interface Input {
  messages: ChatMessage[];
  plugins: ChromeArgs[0];
  models: ChromeArgs[2];
  sel: ChromeArgs[3];
  currentSession: ChromeArgs[1];
  providers: ProviderRow[];
}

/** 会话头展示值（成员、活动、模型标签、鉴权告警、模式项）的纯派生集合。 */
export function useAppDerived({ messages, plugins, models, sel, currentSession, providers }: Input) {
  const groupMembers = useMemo(() => collectMembers(messages), [messages]);
  const activity = useMemo(() => {
    for (const message of messages) {
      for (const tool of message.tools ?? []) if (tool.status === 'running') return toolActivityLabel(tool.name);
    }
    return null;
  }, [messages]);
  const chrome = sessionChrome(plugins, currentSession, models, sel);
  const provider = sel?.provider ? providers.find((row) => row.id === sel.provider) : undefined;
  const providerAuthFailed = provider?.health?.authFailed ? { label: provider.label, lastError: provider.health.lastError ?? '' } : null;
  const modeItems = [
    { key: 'normal', label: '普通模式', sub: '自由对话', dot: 'var(--muted-foreground)' },
    { key: 'plan', label: '计划模式', sub: '先出计划再执行', dot: 'var(--mode-plan)' },
    { key: 'goal', label: '目标模式', sub: '以目标驱动多轮', dot: 'var(--brand-accent)' },
  ];
  return { groupMembers, activity, providerAuthFailed, modeItems, ...chrome };
}
