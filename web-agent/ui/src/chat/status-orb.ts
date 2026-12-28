// ui/src/chat/status-orb.ts —— 会话头状态球到 Agent 状态的映射
import type { ThinkingOrbState } from '@/lib/thinking-orb/types';

const SEARCH_ACTIVITY = /查资料|打开网页|检索文献|逐行翻找|翻文件|细看文件|翻记忆|翻技能手册|识别文字|读取资料|搜索/;

export interface SessionOrbInput {
  liveState: 'open' | 'down';
  streaming: boolean;
  activity: string | null;
  awaitingUser?: boolean;
}

export function isSearchingActivity(activity: string | null): boolean {
  return Boolean(activity && SEARCH_ACTIVITY.test(activity));
}

export function sessionOrbState({ liveState, streaming, activity, awaitingUser }: SessionOrbInput): ThinkingOrbState {
  if (liveState === 'down') return 'idle';
  if (awaitingUser) return 'listening';
  if (streaming) return isSearchingActivity(activity) ? 'searching' : 'thinking';
  return 'idle';
}
