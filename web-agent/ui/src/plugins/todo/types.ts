import type { PersonalItem } from '../../../../core/todo/items';
import type { RunInfo } from '../../run-api';

export interface Attempt {
  runId: string;
  itemRevision: number;
  run?: RunInfo;
}
export interface Row extends PersonalItem {
  attempts: Attempt[];
}
export const statuses = { todo: '待办', review: '结果待确认', done: '已完成', archived: '已归档' } as const;
/** 待办运行在 iframe 里时交给宿主打开会话，独立页则直接跳转 */
export function openSession(id: string) {
  if (window.parent !== window) window.parent.postMessage({ type: 'maharness:open-session', sessionId: id }, location.origin);
  else location.href = `/?session=${encodeURIComponent(id)}`;
}
