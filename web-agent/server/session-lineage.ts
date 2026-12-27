// server/session-lineage.ts —— 会话分支谱系树与同位消息版本组计算（对标 ChatGPT branch tree / branch navigator）。
import type { Message, Session } from '../kernel/types';
import type { SessionBranchVersionGroup, SessionBranchVersionOption, SessionLineageNode } from '../contracts/api';

export interface LineageSnapshot {
  rootId: string;
  family: Session[];
  messageCounts: Map<string, number>;
  userMessages: Map<string, Message[]>;
}

function isVisibleChatMessage(m: Message): boolean {
  return m.role !== 'system';
}

function findRootId(sessions: Session[], current: Session): string {
  const byId = new Map(sessions.map((s) => [s.id, s]));
  let cur = current;
  const seen = new Set<string>([cur.id]);
  while (cur.parentSessionId) {
    const parent = byId.get(cur.parentSessionId);
    if (!parent || seen.has(parent.id)) break;
    seen.add(parent.id);
    cur = parent;
  }
  return cur.id;
}

function collectFamily(sessions: Session[], rootId: string): Session[] {
  const byParent = new Map<string, Session[]>();
  for (const s of sessions) {
    if (!s.parentSessionId) continue;
    const list = byParent.get(s.parentSessionId) ?? [];
    list.push(s);
    byParent.set(s.parentSessionId, list);
  }
  const root = sessions.find((s) => s.id === rootId);
  const out: Session[] = root ? [root] : [];
  const queue = [rootId];
  const seen = new Set<string>([rootId]);
  while (queue.length) {
    const id = queue.shift() as string;
    for (const child of (byParent.get(id) ?? []).sort((a, b) => a.updatedAt - b.updatedAt)) {
      if (seen.has(child.id)) continue;
      seen.add(child.id);
      out.push(child);
      queue.push(child.id);
    }
  }
  return out;
}

export function buildLineageSnapshot(
  sessions: Session[],
  current: Session,
  loadMessages: (sessionId: string) => Message[],
): LineageSnapshot {
  const rootId = findRootId(sessions, current);
  const family = collectFamily(sessions, rootId);
  const messageCounts = new Map<string, number>();
  const userMessages = new Map<string, Message[]>();
  for (const s of family) {
    const visible = loadMessages(s.id).filter(isVisibleChatMessage);
    messageCounts.set(s.id, visible.length);
    userMessages.set(
      s.id,
      visible.filter((m) => m.role === 'user'),
    );
  }
  return { rootId, family, messageCounts, userMessages };
}

function toTreeNode(
  s: Session,
  childrenByParent: Map<string, Session[]>,
  currentId: string,
  counts: Map<string, number>,
  depth: number,
): SessionLineageNode {
  const kids = (childrenByParent.get(s.id) ?? []).slice(0, depth > 40 ? 0 : undefined);
  return {
    id: s.id,
    title: s.title || '未命名会话',
    ...(s.parentSessionId ? { parentSessionId: s.parentSessionId } : {}),
    ...(s.branchRootId ? { branchRootId: s.branchRootId } : {}),
    ...(typeof s.forkIndex === 'number' ? { forkIndex: s.forkIndex } : {}),
    messageCount: counts.get(s.id) ?? 0,
    updatedAt: s.updatedAt,
    archived: s.archived ?? 0,
    isCurrent: s.id === currentId,
    children: kids.map((c) => toTreeNode(c, childrenByParent, currentId, counts, depth + 1)),
  };
}

export function buildLineageTree(snapshot: LineageSnapshot, currentId: string): SessionLineageNode {
  const childrenByParent = new Map<string, Session[]>();
  const root = snapshot.family.find((s) => s.id === snapshot.rootId) ?? snapshot.family[0];
  for (const s of snapshot.family) {
    if (s.id === root?.id) continue;
    const pid = s.parentSessionId && snapshot.family.some((p) => p.id === s.parentSessionId) ? s.parentSessionId : root.id;
    const list = childrenByParent.get(pid) ?? [];
    list.push(s);
    childrenByParent.set(pid, list);
  }
  return toTreeNode(root, childrenByParent, currentId, snapshot.messageCounts, 0);
}

function sameUserPrefix(a: Message[], b: Message[], count: number): boolean {
  for (let i = 0; i < count; i++) {
    if ((a[i]?.content ?? '').trim() !== (b[i]?.content ?? '').trim()) return false;
  }
  return true;
}

function groupOptionsAt(index: number, snapshot: LineageSnapshot, current: Session, currentList: Message[]): SessionBranchVersionOption[] {
  const options: SessionBranchVersionOption[] = [];
  const seenText = new Set<string>();
  const ordered = [current, ...snapshot.family.filter((s) => s.id !== current.id).sort((a, b) => a.updatedAt - b.updatedAt)];
  for (const s of ordered) {
    const list = s.id === current.id ? currentList : (snapshot.userMessages.get(s.id) ?? []);
    const msg = list[index];
    if (!msg || !sameUserPrefix(list, currentList, index)) continue;
    const key = (msg.content ?? '').trim();
    if (seenText.has(key)) continue;
    seenText.add(key);
    options.push({
      sessionId: s.id,
      title: s.title || '未命名会话',
      messageId: msg.id,
      preview: (msg.content ?? '').replace(/\s+/g, ' ').trim().slice(0, 80),
      isCurrent: s.id === current.id,
    });
  }
  return options;
}

/** 计算当前会话各用户消息位置上的兄弟分支版本组（仅返回存在 2 个及以上不同版本的位置）。 */
export function collectBranchVersions(
  snapshot: LineageSnapshot,
  current: Session,
  currentMessages: Message[],
): SessionBranchVersionGroup[] {
  const currentList = currentMessages.filter((m) => m.role === 'user' && isVisibleChatMessage(m));
  const groups: SessionBranchVersionGroup[] = [];
  const limit = Math.min(currentList.length, 200);
  for (let index = 0; index < limit; index++) {
    const options = groupOptionsAt(index, snapshot, current, currentList);
    if (options.length < 2 || !options.some((o) => o.isCurrent)) continue;
    groups.push({ userIndex: index, currentMessageId: currentList[index].id, options });
  }
  return groups;
}
