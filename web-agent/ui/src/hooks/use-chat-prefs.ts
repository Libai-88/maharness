import { useCallback, useEffect, useState } from 'react';
import { toast } from 'sonner';
import { configApi } from '../api';
import type { ContextPreset, ReasoningEffortChoice } from '../types';

export type AutoContextPreset = Exclude<ContextPreset, 'custom'>;

export interface ChatPrefs {
  reasoningEffort: ReasoningEffortChoice;
  contextPreset: AutoContextPreset;
}

export const DEFAULT_CHAT_PREFS: ChatPrefs = { reasoningEffort: 'auto', contextPreset: 'auto' };

export const REASONING_OPTIONS: { value: ReasoningEffortChoice; label: string }[] = [
  { value: 'auto', label: '自动' },
  { value: 'none', label: '关闭' },
  { value: 'low', label: '低' },
  { value: 'medium', label: '中' },
  { value: 'high', label: '高' },
];

export function contextOptionsFor(windowTokens?: number | null): { value: AutoContextPreset; label: string }[] {
  const window = windowTokens && Number.isFinite(windowTokens) && windowTokens > 0 ? windowTokens : undefined;
  const options: { value: AutoContextPreset; label: string }[] = [
    { value: 'auto', label: window ? `自动（${Math.round(window / 1000)}K）` : '自动' },
  ];
  if (window && window >= 32_000) options.push({ value: 'standard', label: '标准 32K' });
  if (window && window >= 128_000) options.push({ value: 'long', label: '长上下文 128K' });
  if (window && window > 32_000) options.push({ value: 'max', label: '最大' });
  return options;
}

function asAutoPreset(value: unknown): AutoContextPreset {
  return value === 'standard' || value === 'long' || value === 'max' ? value : 'auto';
}

function asReasoning(value: unknown): ReasoningEffortChoice {
  return value === 'none' || value === 'low' || value === 'medium' || value === 'high' ? value : 'auto';
}

/** 模型偏好：读取全局默认（context.preset / agent.reasoningEffort），修改时写回配置。 */
export function useChatPrefs() {
  const [chatPrefs, setChatPrefs] = useState<ChatPrefs>(DEFAULT_CHAT_PREFS);
  useEffect(() => {
    let alive = true;
    configApi
      .get()
      .then((cfg) => {
        if (!alive) return;
        setChatPrefs({
          reasoningEffort: asReasoning(cfg.agent.reasoningEffort),
          contextPreset: asAutoPreset(cfg.context.preset),
        });
      })
      .catch(() => {
        /* 配置尚未加载时保持 auto；不阻塞对话 */
      });
    return () => {
      alive = false;
    };
  }, []);

  const changeChatPrefs = useCallback(async (patch: Partial<ChatPrefs>) => {
    let previous: ChatPrefs = DEFAULT_CHAT_PREFS;
    setChatPrefs((prev) => {
      previous = prev;
      return { ...prev, ...patch };
    });
    try {
      await configApi.patch({
        ...(patch.reasoningEffort ? { agent: { reasoningEffort: patch.reasoningEffort } } : {}),
        ...(patch.contextPreset ? { context: { preset: patch.contextPreset } } : {}),
      });
    } catch (err) {
      setChatPrefs(previous);
      toast.error(`模型偏好没保存上：${err instanceof Error ? err.message : String(err)}`);
    }
  }, []);

  return { chatPrefs, changeChatPrefs };
}
