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
    <div className="mx-auto hidden items-center gap-2 text-center text-[10px] text-muted-foreground sm:flex">
      {KEYS.map(([key, label], index) => (
        <span key={key} className="inline-flex items-center gap-1">
          {index > 0 && <span className="mr-1 text-muted-foreground/25">·</span>}
          <Kbd className="rounded border-0 bg-transparent px-1 shadow-none">{key}</Kbd>
          {label}
        </span>
      ))}
    </div>
  );
}
