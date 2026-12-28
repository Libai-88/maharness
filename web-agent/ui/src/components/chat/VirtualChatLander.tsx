import { useEffect, type RefObject } from 'react';

const NAV_KEYS = new Set(['ArrowUp', 'ArrowDown', 'PageUp', 'PageDown', 'Home', 'End', ' ']);

function selectorFor(messageId: string): string {
  const escaped = typeof CSS !== 'undefined' && CSS.escape ? CSS.escape(messageId) : messageId.replace(/["\\]/g, '\\$&');
  return `[data-message-id="${escaped}"]`;
}

function bindCancel(viewport: HTMLDivElement, cancel: () => void): () => void {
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

interface Props {
  targetId: string | null;
  requestKey?: string | number | null;
  scrollToMessage: (messageId: string, align?: 'center' | 'start') => boolean;
  viewportRef: RefObject<HTMLDivElement | null>;
}

/** 虚拟列表的跳转落点：先把目标行滚进窗口，等它挂载并稳定两帧后高亮 1.8s。 */
export default function VirtualChatLander({ targetId, requestKey, scrollToMessage, viewportRef }: Props) {
  // biome-ignore lint/correctness/useExhaustiveDependencies: requestKey 用来重放同一个目标的跳转
  useEffect(() => {
    if (!targetId) return;
    const viewport = viewportRef.current;
    if (!viewport) return;
    let cancelled = false;
    let frame = 0;
    let timer = 0;
    let landed: HTMLElement | null = null;
    const started = performance.now();
    const clearMark = () => {
      if (timer) window.clearTimeout(timer);
      timer = 0;
      landed?.removeAttribute('data-landed');
      landed = null;
    };
    const cancel = () => {
      if (cancelled) return;
      cancelled = true;
      clearMark();
      if (frame) cancelAnimationFrame(frame);
    };
    const unbind = bindCancel(viewport, cancel);
    const tick = () => {
      if (cancelled) return;
      const element = viewport.querySelector<HTMLElement>(selectorFor(targetId));
      if (!element) {
        if (performance.now() - started < 1200) {
          scrollToMessage(targetId, 'center');
          frame = requestAnimationFrame(tick);
        } else cancel();
        return;
      }
      frame = requestAnimationFrame(() => {
        frame = requestAnimationFrame(() => {
          if (cancelled) return;
          scrollToMessage(targetId, 'center');
          const final = viewport.querySelector<HTMLElement>(selectorFor(targetId));
          if (final) {
            landed = final;
            final.setAttribute('data-landed', 'true');
            timer = window.setTimeout(clearMark, 1800);
          }
        });
      });
    };
    scrollToMessage(targetId, 'center');
    frame = requestAnimationFrame(tick);
    return () => {
      cancel();
      unbind();
      if (frame) cancelAnimationFrame(frame);
      clearMark();
    };
  }, [targetId, requestKey, scrollToMessage, viewportRef]);
  return null;
}
