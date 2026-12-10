import { TriangleAlert } from 'lucide-react';
import type { ViewIssue } from './spec';

function safeJson(value: unknown): string {
  try {
    return JSON.stringify(value, null, 2);
  } catch {
    return '[无法序列化]';
  }
}

/**
 * 视图降级：只替换视图区域，不吞掉回答正文。
 * 用户至少能看到「为什么没渲染」和原始 payload，复制给开发者即可复现。
 */
export function ViewFallback({ payload, issues, reason }: { payload: unknown; issues: ViewIssue[]; reason?: string }) {
  const first = issues[0];
  return (
    <div className="rounded-xl border border-border/70 bg-muted/25 px-3.5 py-3" data-genui="fallback" role="note">
      <div className="flex items-start gap-2.5">
        <TriangleAlert className="mt-0.5 size-4 shrink-0 text-[var(--brand-gold)]" aria-hidden="true" />
        <div className="min-w-0">
          <div className="text-xs font-medium text-foreground/85">{reason ?? '视图暂不可用，已保留文字回答'}</div>
          {first ? <div className="mt-0.5 break-words text-[11px] leading-relaxed text-muted-foreground">{first.message}</div> : null}
          {issues.length > 1 ? <div className="mt-0.5 text-[11px] text-muted-foreground">另有 {issues.length - 1} 个问题</div> : null}
        </div>
      </div>
      <details className="mt-2">
        <summary className="cursor-pointer text-[11px] text-muted-foreground hover:text-foreground">查看视图数据</summary>
        <pre className="mt-2 max-h-64 overflow-auto rounded-lg bg-background/70 p-2.5 font-mono text-[10.5px] leading-relaxed text-muted-foreground">
          {safeJson(payload)}
        </pre>
      </details>
    </div>
  );
}
