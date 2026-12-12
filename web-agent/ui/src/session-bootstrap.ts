/**
 * ui/src/session-bootstrap.ts —— 首屏会话选择（空库建会话 / 深链接补取）。
 *
 * 从 App.loadAll 拆出：分页后首屏可能没有 URL 指向的旧会话，单独按 id 取回即可，
 * 不为了一个深链接把全部历史重新拉一遍。
 */
import { sessionApi } from './api';
import type { Session } from './types';

export interface InitialSessionState {
  sessions: Session[];
  initialSession: Session;
  initialId: string;
}

export async function prepareInitialSession(
  pageSessions: Session[],
  defaultModel: { model: string; provider: string } | undefined,
  wantedId: string | null,
): Promise<InitialSessionState> {
  let sessions = pageSessions;
  if (!sessions.length) {
    const created = await sessionApi.create(defaultModel?.model ?? '', defaultModel?.provider ?? '');
    return { sessions: [created], initialSession: created, initialId: created.id };
  }
  if (wantedId && !sessions.some((session) => session.id === wantedId)) {
    try {
      const found = await sessionApi.get(wantedId);
      sessions = [found, ...sessions];
    } catch {
      /* 会话已删除：回退到首屏第一条 */
    }
  }
  const initialSession = sessions.find((session) => session.id === wantedId) ?? sessions[0];
  if (!initialSession) throw new Error('没有可用会话');
  return { sessions, initialSession, initialId: initialSession.id };
}
