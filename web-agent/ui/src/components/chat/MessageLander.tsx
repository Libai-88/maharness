import { useEffect, type RefObject } from 'react';
import { useMessageScroller } from '@/components/ui/message-scroller';

const NAV_KEYS = new Set(['ArrowUp', 'ArrowDown', 'PageUp', 'PageDown', 'Home', 'End', ' ']);

function selectorFor(messageId: string): string {
  const escaped = typeof CSS !== 'undefined' && CSS.escape ? CSS.escape(messageId) : messageId.replace(/["\\]/g, '\\$&');
  return `[data-message-id="${escaped}"]`;
}

function createLandedMarker() {
  let landedEl: HTMLElement | null = null;
  let clearTimer = 0;
  return {
    mark(element: HTMLElement) {
      if (landedEl && landedEl !== element) landedEl.removeAttribute('data-landed');
      landedEl = element;
      element.setAttribute('data-landed', 'true');
      if (clearTimer) window.clearTimeout(clearTimer);
      clearTimer = window.setTimeout(() => {
        landedEl?.removeAttribute('data-landed');
        landedEl = null;
      }, 1800);
    },
    clear() {
      if (clearTimer) window.clearTimeout(clearTimer);
      clearTimer = 0;
      landedEl?.removeAttribute('data-landed');
      landedEl = null;
    },
  };
}

function bindCancel(viewport: HTMLDivElement, cancel: () => void) {
  const onKeyDown = (event: KeyboardEvent) => {
    if (NAV_KEYS.has(event.key) || event.key === 'Escape') cancel();
  };
  viewport.addEventListener('wheel', cancel, { passive: true });
  viewport.addEventListener('touchstart', cancel, { passive: true });
  viewport.addEventListener('touchmove', cancel, { passive: true });
  window.addEventListener('keydown', onKeyDown, true);
  return () => {
    viewport.removeEventListener('wheel', cancel);
    viewport.removeEventListener('touchstart', cancel);
    viewport.removeEventListener('touchmove', cancel);
    window.removeEventListener('keydown', onKeyDown, true);
  };
}

function createLayoutCorrection({
  viewport,
  targetId,
  isCancelled,
  recenter,
}: {
  viewport: HTMLDivElement;
  targetId: string;
  isCancelled: () => boolean;
  recenter: () => boolean;
}) {
  let resizeObserver: ResizeObserver | null = null;
  let resizeFrame = 0;
  let deadlineTimer = 0;
  const started = performance.now();
  const stop = () => {
    resizeObserver?.disconnect();
    resizeObserver = null;
    if (resizeFrame) {
      cancelAnimationFrame(resizeFrame);
      resizeFrame = 0;
    }
    if (deadlineTimer) {
      window.clearTimeout(deadlineTimer);
      deadlineTimer = 0;
    }
  };
  const start = () => {
    if (typeof ResizeObserver === 'undefined') return;
    resizeObserver = new ResizeObserver(() => {
      if (isCancelled()) return;
      if (performance.now() - started > 800) {
        stop();
        return;
      }
      if (resizeFrame) cancelAnimationFrame(resizeFrame);
      resizeFrame = requestAnimationFrame(() => {
        resizeFrame = 0;
        recenter();
      });
    });
    const target = viewport.querySelector<HTMLElement>(selectorFor(targetId));
    if (target) resizeObserver.observe(target);
    const content = viewport.querySelector<HTMLElement>('[data-slot="message-scroller-content"]');
    if (content) resizeObserver.observe(content);
    deadlineTimer = window.setTimeout(stop, 800);
  };
  return { start, stop };
}

function recenterTarget(
  viewport: HTMLDivElement,
  targetId: string,
  scrollToMessage: (messageId: string, options: { align: 'center'; behavior: 'auto' }) => boolean,
  isCancelled: () => boolean,
  mark: (element: HTMLElement) => void,
) {
  if (isCancelled()) return false;
  const element = viewport.querySelector<HTMLElement>(selectorFor(targetId));
  if (!element) return false;
  // 居中落点：消息留在视口中央，四周自然保留留白，避免贴边阅读。
  const ok = scrollToMessage(targetId, { align: 'center', behavior: 'auto' });
  if (ok) mark(element);
  return ok;
}

interface Props {
  targetId: string | null;
  requestKey?: string | number | null;
  viewportRef: RefObject<HTMLDivElement | null>;
}

/**
 * 统一的消息跳转落点：等待目标出现 → 两帧渲染 → 居中 → 最多 800ms 布局纠正。
 * 用户滚轮、触摸或导航按键会立刻取消自动定位，落点标记 1.8s 后清除。
 */
export default function MessageLander({ targetId, requestKey, viewportRef }: Props) {
  const { scrollToMessage } = useMessageScroller();
  // biome-ignore lint/correctness/useExhaustiveDependencies: requestKey 用来重放对同一目标的跳转
  useEffect(() => {
    if (!targetId) return;
    const viewport = viewportRef.current;
    if (!viewport) return;
    let cancelled = false;
    let frame = 0;
    const started = performance.now();
    const marker = createLandedMarker();
    const findTarget = () => viewport.querySelector<HTMLElement>(selectorFor(targetId));
    const recenter = () =>
      recenterTarget(
        viewport,
        targetId,
        scrollToMessage,
        () => cancelled,
        (element) => marker.mark(element),
      );
    const correction = createLayoutCorrection({ viewport, targetId, isCancelled: () => cancelled, recenter });
    const cancel = () => {
      if (cancelled) return;
      cancelled = true;
      correction.stop();
      marker.clear();
    };
    const unbind = bindCancel(viewport, cancel);
    const tick = () => {
      if (cancelled) return;
      const target = findTarget();
      if (!target) {
        if (performance.now() - started < 1000) frame = requestAnimationFrame(tick);
        else cancel();
        return;
      }
      frame = requestAnimationFrame(() => {
        frame = requestAnimationFrame(() => {
          if (cancelled) return;
          recenter();
          correction.start();
        });
      });
    };
    frame = requestAnimationFrame(tick);
    return () => {
      cancel();
      unbind();
      if (frame) cancelAnimationFrame(frame);
    };
  }, [targetId, requestKey, scrollToMessage, viewportRef]);
  return null;
}
