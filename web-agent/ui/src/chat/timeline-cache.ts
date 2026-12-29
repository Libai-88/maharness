// ui/src/chat/timeline-cache.ts —— 聊天时间线结构共享缓存（有界容量，避免流式帧全量重建历史气泡）
import type { ChatMessage } from '../types';
import type { ChatMarkerItem, ChatPart, ChatRun, ChatTurn } from './model';

interface RunEntry {
  statusKey: string | null;
  content: string;
  reasoning: string | undefined;
  narration: string[] | undefined;
  retryFrom: number | undefined;
  retryFromReasoning: number | undefined;
  streaming: boolean;
  cached: boolean;
  stopped: boolean | undefined;
  error: string | undefined;
  errorRaw: string | undefined;
  requestKey: string | undefined;
  taskVerification: ChatMessage['taskVerification'];
  view: unknown;
  tools: ChatMessage['tools'];
  run: ChatRun;
}

const runCache = new WeakMap<ChatMessage, RunEntry>();
const turnCache = new Map<string, ChatTurn>();
const markerCache = new Map<string, ChatMarkerItem>();

function statusKeyOf(message: ChatMessage, statusText?: string | null): string | null {
  return message.streaming && !message.content ? (statusText ?? '') : null;
}

function sameRunEntry(entry: RunEntry, message: ChatMessage, statusKey: string | null): boolean {
  return (
    entry.statusKey === statusKey &&
    entry.content === message.content &&
    entry.reasoning === message.reasoning &&
    entry.narration === message.narration &&
    entry.retryFrom === message.retryFrom &&
    entry.retryFromReasoning === message.retryFromReasoning &&
    entry.streaming === !!message.streaming &&
    entry.cached === !!message.cached &&
    entry.stopped === message.stopped &&
    entry.error === message.error &&
    entry.errorRaw === message.errorRaw &&
    entry.requestKey === message.requestKey &&
    entry.taskVerification === message.taskVerification &&
    entry.view === message.view &&
    entry.tools === message.tools
  );
}

function lruPut<K, V>(map: Map<K, V>, key: K, value: V, max: number): void {
  map.delete(key);
  map.set(key, value);
  if (map.size > max) {
    const oldest = map.keys().next().value;
    if (oldest !== undefined) map.delete(oldest);
  }
}

export function cachedRun(
  message: ChatMessage,
  statusText: string | null | undefined,
  buildParts: (message: ChatMessage, statusText?: string | null) => ChatPart[],
): ChatRun {
  const statusKey = statusKeyOf(message, statusText);
  const hit = runCache.get(message);
  if (hit && sameRunEntry(hit, message, statusKey)) return hit.run;
  const run: ChatRun = {
    id: `run:${message.id}`,
    message,
    parts: buildParts(message, statusText),
    streaming: !!message.streaming,
    cached: !!message.cached,
  };
  runCache.set(message, {
    statusKey,
    content: message.content,
    reasoning: message.reasoning,
    narration: message.narration,
    retryFrom: message.retryFrom,
    retryFromReasoning: message.retryFromReasoning,
    streaming: !!message.streaming,
    cached: !!message.cached,
    stopped: message.stopped,
    error: message.error,
    errorRaw: message.errorRaw,
    requestKey: message.requestKey,
    taskVerification: message.taskVerification,
    view: message.view,
    tools: message.tools,
    run,
  });
  return run;
}

export function cachedTurn(turn: ChatTurn): ChatTurn {
  const prev = turnCache.get(turn.id);
  const reusable =
    prev && prev.user === turn.user && prev.runs.length === turn.runs.length && turn.runs.every((run, index) => prev.runs[index] === run);
  const result = reusable ? prev : turn;
  lruPut(turnCache, turn.id, result, 512);
  return result;
}

export function cachedMarker(marker: ChatMarkerItem): ChatMarkerItem {
  const prev = markerCache.get(marker.id);
  const reusable =
    prev && prev.marker === marker.marker && prev.content === marker.content && prev.member === marker.member && prev.ts === marker.ts;
  const result = reusable ? prev : marker;
  lruPut(markerCache, marker.id, result, 512);
  return result;
}
