/**
 * 消息级会话分支事件与“编辑重发”待发送草稿（单机前端内闭环）。
 *
 * 事件链路：
 * 1. 气泡菜单/编辑弹窗调用 requestSessionBranch 发出 maharness:session-branch-request；
 * 2. useSessionForkListener 调后端 fork，若带 draft 则登记待发送草稿并切到新会话；
 * 3. useSessionLoad 在新会话历史装载完成后取出草稿并发出 maharness:session-branch-ready；
 * 4. useChatSend 收到后向新会话发送编辑后的消息，确保不会与历史装载竞态。
 */
import type { SessionForkResponse } from './generated/contracts';

export type SessionForkBoundary = 'through' | 'before';

export interface BranchDraft {
  text: string;
  images?: string[];
}

export interface PendingBranchDraft extends BranchDraft {
  sessionId: string;
  createdAt: number;
}

export interface SessionBranchRequestDetail {
  sessionId: string;
  messageId: string;
  boundary: SessionForkBoundary;
  title?: string;
  draft?: BranchDraft;
}

interface InternalBranchRequestDetail extends SessionBranchRequestDetail {
  resolve: (result: SessionForkResponse) => void;
  reject: (error: Error) => void;
}

export const SESSION_BRANCH_REQUEST_EVENT = 'maharness:session-branch-request';
export const SESSION_BRANCH_READY_EVENT = 'maharness:session-branch-ready';

const DRAFT_TTL_MS = 60_000;
const pendingDrafts = new Map<string, PendingBranchDraft>();

/** 请求从指定消息创建分支；成功后返回新会话响应，失败向调用方抛出可读错误。 */
export function requestSessionBranch(detail: SessionBranchRequestDetail): Promise<SessionForkResponse> {
  return new Promise((resolve, reject) => {
    const event = new CustomEvent<InternalBranchRequestDetail>(SESSION_BRANCH_REQUEST_EVENT, {
      detail: { ...detail, resolve, reject },
    });
    window.dispatchEvent(event);
  });
}

/** 登记新分支加载完成后要自动发送的编辑草稿。 */
export function setPendingBranchDraft(draft: Omit<PendingBranchDraft, 'createdAt'>): void {
  pendingDrafts.set(draft.sessionId, { ...draft, createdAt: Date.now() });
}

/** 取出并清掉草稿；过期草稿不自动发送，避免用户离开后再次打开旧会话误触发送。 */
export function takePendingBranchDraft(sessionId: string): PendingBranchDraft | null {
  const draft = pendingDrafts.get(sessionId);
  if (!draft) return null;
  pendingDrafts.delete(sessionId);
  if (Date.now() - draft.createdAt > DRAFT_TTL_MS) return null;
  return draft;
}

/** 新会话历史装载完成后消费草稿并广播就绪事件，交由发送链路自动发送。 */
export function dispatchPendingBranchDraft(sessionId: string): void {
  const draft = takePendingBranchDraft(sessionId);
  if (draft) window.dispatchEvent(new CustomEvent(SESSION_BRANCH_READY_EVENT, { detail: draft }));
}

/** 测试/切会话清理用：丢弃尚未消费的草稿。 */
export function clearPendingBranchDrafts(): void {
  pendingDrafts.clear();
}
