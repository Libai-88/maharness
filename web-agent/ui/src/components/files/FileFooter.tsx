import { fileStats, fileTypeLabel, pathSegments } from '../../files-view';

export default function FileFooter({
  path,
  hasMaterial,
  text,
  editing,
  dirty,
}: {
  path: string | null;
  hasMaterial: boolean;
  text: string;
  editing: boolean;
  dirty: boolean;
}) {
  if (hasMaterial) {
    return (
      <footer className="flex h-9 shrink-0 items-center gap-3 border-t border-border/60 bg-background/55 px-3 text-[11px] text-muted-foreground sm:px-5">
        <span>文件版本已记录</span>
      </footer>
    );
  }
  const stats = fileStats(text);
  const segments = path ? pathSegments(path) : [];
  const parent = segments.slice(0, -1).join(' › ');
  return (
    <footer className="flex h-9 shrink-0 items-center justify-between gap-3 border-t border-border/60 bg-background/55 px-3 text-[11px] text-muted-foreground sm:px-5">
      {path ? (
        <span className="flex min-w-0 items-center gap-1.5">
          <span className="shrink-0 rounded border border-border/70 bg-muted/50 px-1.5 font-mono text-[10px] leading-4 text-foreground/75">
            {fileTypeLabel(path)}
          </span>
          <span className="truncate">{parent || '工作区根目录'}</span>
        </span>
      ) : (
        <span className="tracking-[0.08em]">阅览台待命</span>
      )}
      <span className="flex shrink-0 items-center gap-2 tabular-nums">
        {editing && dirty && (
          <span className="flex items-center gap-1 rounded bg-state-attention px-1.5 py-0.5 text-[10px] font-medium text-foreground/85">
            <span className="size-1.5 rounded-full bg-state-warning" aria-hidden="true" />
            未保存
          </span>
        )}
        {editing && <span className="hidden sm:inline">Ctrl/⌘+S 保存</span>}
        {path && (
          <span>
            {stats.lines} 行 · {stats.chars.toLocaleString('zh-CN')} 字
          </span>
        )}
        <span>UTF-8</span>
      </span>
    </footer>
  );
}
