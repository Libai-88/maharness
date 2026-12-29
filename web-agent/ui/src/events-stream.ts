// ui/src/events-stream.ts —— 全局总线共享多路复用 EventSource（每标签页 1 条物理连接）
import type { BusEvent } from './types';

interface SharedEventSubscriber {
  onEvent: (e: BusEvent) => void;
  onState?: (s: 'open' | 'down') => void;
}

const eventSubscribers = new Set<SharedEventSubscriber>();
let sharedEventSource: EventSource | undefined;
let sharedEventRetryTimer: ReturnType<typeof setTimeout> | undefined;
let sharedEventOpen = false;
let sharedEventRetryMs = 1_000;

function clearSharedEventRetry(): void {
  if (sharedEventRetryTimer !== undefined) {
    clearTimeout(sharedEventRetryTimer);
    sharedEventRetryTimer = undefined;
  }
}

function notifyEventSubscribersState(state: 'open' | 'down'): void {
  for (const sub of [...eventSubscribers]) {
    try {
      sub.onState?.(state);
    } catch {
      /* 单个订阅者状态处理异常不影响其它订阅者 */
    }
  }
}

function connectSharedEventSource(): void {
  if (eventSubscribers.size === 0) return;
  clearSharedEventRetry();
  const next = new EventSource('/api/events');
  sharedEventSource = next;
  sharedEventOpen = false;
  next.addEventListener('open', () => {
    if (sharedEventSource !== next) return;
    sharedEventOpen = true;
    sharedEventRetryMs = 1_000;
    notifyEventSubscribersState('open');
  });
  next.addEventListener('error', () => {
    if (sharedEventSource !== next) return;
    sharedEventOpen = false;
    notifyEventSubscribersState('down');
    next.close();
    sharedEventSource = undefined;
    sharedEventRetryTimer = setTimeout(() => {
      sharedEventRetryTimer = undefined;
      connectSharedEventSource();
    }, sharedEventRetryMs);
    sharedEventRetryMs = Math.min(sharedEventRetryMs * 2, 15_000);
  });
  next.addEventListener('event', (ev) => {
    if (sharedEventSource !== next) return;
    let parsed: BusEvent;
    try {
      parsed = JSON.parse((ev as MessageEvent).data) as BusEvent;
    } catch {
      return;
    }
    for (const sub of [...eventSubscribers]) {
      try {
        sub.onEvent(parsed);
      } catch {
        /* 单个订阅者异常不阻断事件扇出 */
      }
    }
  });
}

function reconnectSharedEventsOnline(): void {
  if (eventSubscribers.size === 0) return;
  sharedEventSource?.close();
  sharedEventSource = undefined;
  sharedEventOpen = false;
  sharedEventRetryMs = 1_000;
  connectSharedEventSource();
}

function markSharedEventsOffline(): void {
  sharedEventOpen = false;
  clearSharedEventRetry();
  notifyEventSubscribersState('down');
  sharedEventSource?.close();
  sharedEventSource = undefined;
}

function stopSharedEventSource(): void {
  clearSharedEventRetry();
  sharedEventSource?.close();
  sharedEventSource = undefined;
  sharedEventOpen = false;
  window.removeEventListener('online', reconnectSharedEventsOnline);
  window.removeEventListener('offline', markSharedEventsOffline);
}

/** 全局事件订阅（Trace / plan / todo / 审批 / provider）：共享一条物理 SSE 并本地扇出。 */
export function subscribeEvents(onEvent: (e: BusEvent) => void, onState?: (s: 'open' | 'down') => void): () => void {
  const subscriber: SharedEventSubscriber = { onEvent, onState };
  const wasEmpty = eventSubscribers.size === 0;
  eventSubscribers.add(subscriber);
  if (wasEmpty) {
    window.addEventListener('online', reconnectSharedEventsOnline);
    window.addEventListener('offline', markSharedEventsOffline);
    connectSharedEventSource();
  } else if (sharedEventOpen) {
    try {
      onState?.('open');
    } catch {
      /* 忽略订阅者初始状态回调异常 */
    }
  }
  return () => {
    eventSubscribers.delete(subscriber);
    if (eventSubscribers.size === 0) stopSharedEventSource();
  };
}
