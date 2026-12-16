import { useEffect, type RefObject } from 'react';

function selectorFor(messageId: string): string {
  const escaped = typeof CSS !== 'undefined' && CSS.escape ? CSS.escape(messageId) : messageId.replace(/["\\]/g, '\\$&');
  return `[data-message-id="${escaped}"]`;
}

/** 用 IntersectionObserver 判断当前阅读轮次，不在 scroll 事件里高频计算。 */
export default function OutlineTracker({
  viewportRef,
  anchors,
  onChange,
}: {
  viewportRef: RefObject<HTMLDivElement | null>;
  anchors: string[];
  onChange: (anchorId: string | null) => void;
}) {
  const anchorKey = anchors.join('|');
  useEffect(() => {
    const viewport = viewportRef.current;
    const ids = anchorKey ? anchorKey.split('|') : [];
    if (!viewport || !ids.length) {
      onChange(null);
      return;
    }
    const elements = ids
      .map((anchorId) => ({ anchorId, element: viewport.querySelector<HTMLElement>(selectorFor(anchorId)) }))
      .filter((item): item is { anchorId: string; element: HTMLElement } => item.element !== null);
    if (!elements.length) return;
    const sync = () => {
      const viewportTop = viewport.getBoundingClientRect().top;
      const readingLine = viewportTop + viewport.clientHeight * 0.5;
      let current = elements[0].anchorId;
      for (const item of elements) {
        if (item.element.getBoundingClientRect().top <= readingLine) current = item.anchorId;
      }
      onChange(current);
    };
    if (typeof IntersectionObserver === 'undefined') {
      sync();
      return;
    }
    const observer = new IntersectionObserver(sync, {
      root: viewport,
      rootMargin: '0px 0px -40% 0px',
      threshold: [0, 0.01],
    });
    for (const item of elements) observer.observe(item.element);
    sync();
    return () => observer.disconnect();
  }, [viewportRef, anchorKey, onChange]);
  return null;
}
