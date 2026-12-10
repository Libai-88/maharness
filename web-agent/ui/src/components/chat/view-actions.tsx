import { useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';
import type { ViewAction } from '../../generated/ui';
import { isSafeOpenUrl } from '../../genui/spec';

function exportView(value: string): string {
  const isJson = (() => {
    try {
      JSON.parse(value);
      return true;
    } catch {
      return false;
    }
  })();
  const isCsv = !isJson && value.includes('\n') && value.split('\n')[0].includes(',');
  const extension = isJson ? 'json' : isCsv ? 'csv' : 'txt';
  const type = isJson ? 'application/json;charset=utf-8' : isCsv ? 'text/csv;charset=utf-8' : 'text/plain;charset=utf-8';
  const url = URL.createObjectURL(new Blob([value], { type }));
  const link = document.createElement('a');
  link.href = url;
  link.download = `maharness-view.${extension}`;
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  return extension;
}

function draftFromView(
  actionText: string | undefined,
  values: Record<string, unknown> | undefined,
  notifyView: (text: string) => void,
  onSend: (text: string) => void,
  onDraft?: (text: string) => void,
): void {
  const fields = values && Object.keys(values).length ? `\n${JSON.stringify(values)}` : '';
  const text = `${actionText ?? ''}${fields}`.trim();
  if (!text) {
    toast.error('这个视图动作没有可发送的内容');
    return;
  }
  if (text.length > 2000) {
    toast.error('视图动作文本超过 2000 字，已拦下');
    return;
  }
  if (onDraft) {
    onDraft(text);
    notifyView('来自视图 · 已填入输入框，按发送继续');
  } else {
    onSend(text);
    notifyView('来自视图 · 已作为消息发送');
  }
}

function runViewAction(
  action: ViewAction,
  values: Record<string, unknown> | undefined,
  notifyView: (text: string) => void,
  onSend: (text: string) => void,
  onDraft?: (text: string) => void,
): void {
  switch (action.kind) {
    case 'prompt':
      draftFromView(action.text, values, notifyView, onSend, onDraft);
      break;
    case 'open':
      if (!action.url || !isSafeOpenUrl(action.url)) {
        toast.error('这个链接不在允许范围内');
        break;
      }
      window.open(action.url, '_blank', 'noopener,noreferrer');
      notifyView('来自视图 · 已在新标签打开');
      break;
    case 'copy':
      if (!action.value) {
        toast.error('这个动作没有可复制的内容');
        break;
      }
      void navigator.clipboard
        .writeText(action.value)
        .then(() => notifyView('来自视图 · 已复制'))
        .catch(() => toast.error('复制失败，请重试'));
      break;
    case 'export': {
      if (!action.value) {
        toast.error('这个动作没有可导出的内容');
        break;
      }
      const extension = exportView(action.value);
      notifyView(`来自视图 · 已导出 ${extension.toUpperCase()}`);
      break;
    }
  }
}

export function useViewActions(onSend: (text: string) => void, onDraft?: (text: string) => void) {
  const [viewNotice, setViewNotice] = useState<string | null>(null);
  const noticeTimer = useRef<number | null>(null);
  const actionLog = useRef<number[]>([]);
  useEffect(
    () => () => {
      if (noticeTimer.current !== null) window.clearTimeout(noticeTimer.current);
    },
    [],
  );

  const notifyView = (text: string) => {
    setViewNotice(text);
    if (noticeTimer.current !== null) window.clearTimeout(noticeTimer.current);
    noticeTimer.current = window.setTimeout(() => setViewNotice(null), 1600);
  };

  const withinRateLimit = () => {
    const now = Date.now();
    const recent = actionLog.current.filter((time) => now - time < 60_000);
    if (recent.length >= 20 || (recent.length > 0 && now - recent[recent.length - 1] < 500)) {
      notifyView('操作太频繁，请稍后再试');
      return false;
    }
    actionLog.current = [...recent, now];
    return true;
  };

  const handleViewAction = (action: ViewAction, values?: Record<string, unknown>) => {
    if (withinRateLimit()) runViewAction(action, values, notifyView, onSend, onDraft);
  };

  return { viewNotice, handleViewAction };
}

export function ViewNotice({ text }: { text: string | null }) {
  return text ? (
    <div
      role="status"
      aria-live="polite"
      className="pointer-events-none fixed bottom-5 left-1/2 z-50 flex max-w-[calc(100vw-2rem)] -translate-x-1/2 items-start gap-2 rounded-xl border border-border bg-card px-3.5 py-2.5 text-xs text-foreground/85 shadow-lg"
    >
      <span className="rounded-full border border-[color-mix(in_oklab,var(--brand-moss)_35%,var(--border))] px-1.5 py-0.5 text-[9px] tracking-wide text-[var(--brand-moss)] uppercase">
        来自视图
      </span>
      <span className="min-w-0 break-words">{text.replace(/^来自视图 · /, '')}</span>
    </div>
  ) : null;
}
