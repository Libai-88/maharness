import { Kbd } from '@/components/ui/kbd';

const KEYS: [string, string][] = [
  ['Enter', '发送'],
  ['Shift+Enter', '换行'],
  ['/', '命令'],
  ['Esc', '让它停下'],
];

/** 输入框下方的一行键位提示：键帽 + 极轻的说明，移动端隐藏。 */
export default function ShortcutHints() {
  return (
    <div className="mx-auto hidden items-center gap-2 text-center text-[11px] text-muted-foreground/80 sm:flex">
      {KEYS.map(([key, label], index) => (
        <span key={key} className="inline-flex items-center gap-1">
          {index > 0 && <span className="mr-1 text-muted-foreground/30">·</span>}
          <Kbd className="rounded-md border border-border/60 bg-card/60">{key}</Kbd>
          {label}
        </span>
      ))}
    </div>
  );
}
