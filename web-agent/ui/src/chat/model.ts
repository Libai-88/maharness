import type { ChatMessage, TaskVerificationInfo, ToolStep } from '../types';
import { shouldShowDivider, withJoins } from '../replay';
import { chatTime, sys } from '../voice';
import { cachedMarker, cachedRun, cachedTurn } from './timeline-cache';

export type ChatPart =
  | { kind: 'narration'; id: string; paragraphs: string[]; streaming: boolean }
  | { kind: 'reasoning'; id: string; text: string; streaming: boolean }
  | { kind: 'tool'; id: string; tool: ToolStep }
  | { kind: 'verification'; id: string; verification: TaskVerificationInfo }
  | { kind: 'text'; id: string; text: string; streaming: boolean }
  /** 生成式视图：payload 先经 View 校验；失败只降级这一块，不动正文。 */
  | { kind: 'view'; id: string; payload: unknown }
  | { kind: 'status'; id: string; text: string }
  | { kind: 'failure'; id: string; text: string; raw?: string; retryable: boolean; requestKey?: string }
  | { kind: 'stopped'; id: string; text: string };

export interface ChatRun {
  id: string;
  message: ChatMessage;
  parts: ChatPart[];
  streaming: boolean;
  cached: boolean;
}

export interface ChatTurn {
  kind: 'turn';
  id: string;
  user?: ChatMessage;
  runs: ChatRun[];
}

export interface ChatMarkerItem {
  kind: 'marker';
  id: string;
  marker: 'time' | 'join' | 'system';
  content: string;
  member?: string;
  ts?: number;
}

export type ChatTimelineItem = ChatTurn | ChatMarkerItem;

function appendTerminalParts(parts: ChatPart[], message: ChatMessage, content: string): void {
  if (message.stopped && !content) {
    parts.push({
      kind: 'stopped',
      id: `${message.id}:stopped`,
      text: sys.stopped,
    });
  }

  if (message.error) {
    parts.push({
      kind: 'failure',
      id: `${message.id}:failure`,
      text: message.error,
      raw: message.errorRaw,
      retryable: !message.streaming,
      requestKey: message.requestKey,
    });
  }
}

function pushBodyParts(
  parts: ChatPart[],
  message: ChatMessage,
  content: string,
  reasoning: string | undefined,
  thinking: boolean,
  statusText?: string | null,
): void {
  if (reasoning) {
    parts.push({ kind: 'reasoning', id: `${message.id}:reasoning`, text: reasoning, streaming: thinking });
  }
  if (content) {
    parts.push({ kind: 'text', id: `${message.id}:text`, text: content, streaming: !!message.streaming });
  } else if (message.streaming) {
    parts.push({ kind: 'status', id: `${message.id}:status`, text: statusText || '正在思考…' });
  }
  if (message.view !== undefined) {
    parts.push({ kind: 'view', id: `${message.id}:view`, payload: message.view });
  }
}

function buildParts(message: ChatMessage, statusText?: string | null): ChatPart[] {
  const parts: ChatPart[] = [];
  const content = message.retryFrom ? message.content.slice(message.retryFrom) : message.content;
  const reasoning = message.retryFromReasoning ? (message.reasoning ?? '').slice(message.retryFromReasoning) : message.reasoning;
  const narration = (message.narration ?? []).filter((part) => part.trim());
  const thinking = !!message.streaming && !content && !(message.tools ?? []).some((tool) => tool.status === 'running');

  if (narration.length) {
    parts.push({ kind: 'narration', id: `${message.id}:narration`, paragraphs: narration, streaming: thinking });
  }

  for (const [index, tool] of (message.tools ?? []).entries()) {
    parts.push({ kind: 'tool', id: tool.id ?? `${message.id}:tool:${index}`, tool });
  }

  if (message.taskVerification) {
    parts.push({ kind: 'verification', id: `${message.id}:verification`, verification: message.taskVerification });
  }

  pushBodyParts(parts, message, content, reasoning, thinking, statusText);
  appendTerminalParts(parts, message, content);
  return parts;
}

export function anchorMessageId(message: ChatMessage): string {
  return message.sourceIds?.at(-1) ?? message.id;
}

/** 把搜索结果里的原始行 id 映射到界面气泡的滚动锚点。 */
export function resolveAnchorMessageId(timeline: ChatTimelineItem[], messageId?: string | null): string | null {
  if (!messageId) return null;
  for (const item of timeline) {
    if (item.kind !== 'turn') continue;
    if (item.user?.id === messageId) return item.user.id;
    for (const run of item.runs) {
      if (run.message.id === messageId || run.message.sourceIds?.includes(messageId)) return anchorMessageId(run.message);
    }
  }
  return null;
}

function pushTurn(timeline: ChatTimelineItem[], user: ChatMessage | undefined, runs: ChatRun[]): void {
  if (!user && !runs.length) return;
  const id = user ? `turn:${user.id}` : `turn:assistant:${runs[0].message.id}`;
  timeline.push(cachedTurn({ kind: 'turn', id, ...(user ? { user } : {}), runs }));
}

export function buildChatTimeline(messages: ChatMessage[], statusText?: string | null): ChatTimelineItem[] {
  const timeline: ChatTimelineItem[] = [];
  let currentUser: ChatMessage | undefined;
  let currentRuns: ChatRun[] = [];
  let previousTs: number | undefined;
  const flush = () => {
    pushTurn(timeline, currentUser, currentRuns);
    currentUser = undefined;
    currentRuns = [];
  };

  for (const node of withJoins(messages)) {
    const ts = node.kind === 'msg' ? node.msg.ts : node.ts;
    if (shouldShowDivider(previousTs, ts) && ts) {
      timeline.push(cachedMarker({ kind: 'marker', id: `time:${ts}`, marker: 'time', content: chatTime(ts), ts }));
    }
    if (node.kind === 'join') {
      flush();
      timeline.push(
        cachedMarker({
          kind: 'marker',
          id: `join:${node.key}`,
          marker: 'join',
          content: `${node.member} 加入了协作`,
          member: node.member,
          ts: node.ts,
        }),
      );
    } else if (node.msg.role === 'system') {
      flush();
      timeline.push(
        cachedMarker({ kind: 'marker', id: `system:${node.msg.id}`, marker: 'system', content: node.msg.content, ts: node.msg.ts }),
      );
    } else if (node.msg.role === 'user') {
      flush();
      currentUser = node.msg;
    } else {
      currentRuns.push(cachedRun(node.msg, statusText, buildParts));
    }
    if (ts) previousTs = ts;
  }
  flush();
  return timeline;
}
