/**
 * rail-utils.ts —— 左侧「目录脊」的纯函数
 *
 * 只做四件事：把时间压成页码列放得下的短格式、按置顶/最近/归档切三段、
 * 判断未读与批选全选态、生成会话行的第二行短句。全部可单测，不碰 DOM。
 */
import type { Session } from '../../types';
import { AGENT_NAME, previewOf } from '../../voice';

const WEEKDAYS = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];
const MINUTE = 60_000;
const DAY = 86_400_000;

const pad = (value: number) => String(value).padStart(2, '0');
const dayStart = (date: Date) => new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();

/** 会话行里够用的最小形状，避免纯函数依赖整个 Session 契约。 */
export interface RailSessionLike {
  id: string;
  title?: string;
  lastMsg?: string;
  lastRole?: 'user' | 'assistant';
  role?: string;
  mode?: string;
  updatedAt: number;
  pinned: number;
  archived: number;
}

/** 页码列时间：46px 内可读，永不输出「1970年1月1日」这类长日期把标题挤窄。 */
export function railTime(ts: number, now = Date.now()): string {
  if (!Number.isFinite(ts) || ts <= 0) return '';
  const date = new Date(ts);
  const today = new Date(now);
  const days = Math.round((dayStart(today) - dayStart(date)) / DAY);
  const clock = `${pad(date.getHours())}:${pad(date.getMinutes())}`;
  if (days <= 0) return now - ts < MINUTE ? '刚刚' : clock;
  if (days === 1) return '昨天';
  if (days < 7) return WEEKDAYS[date.getDay()];
  if (date.getFullYear() === today.getFullYear()) return `${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}`;
}

/** 三段会话的分组结果；显式带上 Session，避免 ReturnType 退化成 Pick。 */
export interface RailGroups {
  pinned: Session[];
  recent: Session[];
  archived: Session[];
}

/** 置顶 / 最近 / 归档三段，保持服务端给的顺序。 */
export function railGroups<T extends Pick<RailSessionLike, 'pinned' | 'archived'>>(sessions: T[]) {
  return {
    pinned: sessions.filter((session) => session.pinned && !session.archived),
    recent: sessions.filter((session) => !session.pinned && !session.archived),
    archived: sessions.filter((session) => session.archived),
  };
}

/** 未读：对方刚说完、不是当前会话、且不在批选态。 */
export function isUnread(
  session: RailSessionLike,
  options: { activeId: string | null; managing: boolean; reads: Record<string, number> },
): boolean {
  if (session.id === options.activeId || options.managing) return false;
  return session.lastRole === 'assistant' && session.updatedAt > (options.reads[session.id] ?? 0);
}

export type RailSelection = 'all' | 'some' | 'none';

/** 批选全选态：驱动 `全选会话` 复选框的 true / indeterminate / false。 */
export function selectionState(ids: string[], selected: Iterable<string>): RailSelection {
  const picked = new Set(selected);
  const count = ids.filter((id) => picked.has(id)).length;
  if (!ids.length || count === 0) return 'none';
  return count === ids.length ? 'all' : 'some';
}

/** 会话行第二行：正在输入 > 最后一句 > 接手角色 > 模式 > 空白提示。 */
export function sessionPreview(session: RailSessionLike, typing: boolean): string {
  if (typing) return `${AGENT_NAME}正在输入…`;
  const preview = previewOf(session.lastRole, session.lastMsg);
  if (preview) return preview;
  if (session.role) return `${session.role} 接手了`;
  if (session.mode === 'plan') return '计划模式';
  if (session.mode === 'goal') return '目标模式';
  return '还没聊过，打个招呼吧';
}
