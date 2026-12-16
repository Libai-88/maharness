import { FileText } from 'lucide-react';
import { Button } from '@/components/ui/button';

const HINTS = ['文本可编辑', 'Office / PDF 内容预览', '可带入对话'];

export default function FileEmpty({ compact, onBrowse }: { compact: boolean; onBrowse?: () => void }) {
  return (
    <div className="flex min-h-0 flex-1 items-center justify-center px-4 py-8">
      <div className="w-full max-w-md">
        <div className="relative overflow-hidden rounded-2xl border border-border/70 bg-card px-6 py-7 text-center shadow-[var(--shadow-xs)] sm:px-8">
          <span
            aria-hidden="true"
            className="absolute top-0 right-0 size-8 bg-[linear-gradient(225deg,var(--background)_46%,var(--border)_50%,var(--card)_53%)]"
          />
          <span
            aria-hidden="true"
            className="pointer-events-none absolute inset-x-0 top-0 h-24 bg-[linear-gradient(180deg,var(--page-wash-gold),transparent)]"
          />
          <div className="relative mx-auto grid size-12 place-items-center rounded-2xl border border-border/70 bg-background/70 shadow-[var(--shadow-2xs)]">
            <FileText className="size-5 text-foreground/70" aria-hidden="true" />
          </div>
          <p className="mt-4 text-[10px] font-medium tracking-[0.18em] text-muted-foreground">资料阅览台</p>
          <h2 className="mt-1.5 text-base font-semibold tracking-[-0.01em]">选择文件查看内容</h2>
          <p className="mt-1.5 text-xs leading-5 text-muted-foreground">
            {compact ? '打开文件目录，选择文件进行预览或编辑。' : '在左侧文件树中点击任意文件。'}
          </p>
          <div className="mt-5 flex flex-wrap justify-center gap-1.5">
            {HINTS.map((hint) => (
              <span
                key={hint}
                className="rounded-full border border-border/70 bg-background/55 px-2.5 py-1 text-[11px] text-muted-foreground"
              >
                {hint}
              </span>
            ))}
          </div>
          {compact && onBrowse && (
            <Button type="button" size="sm" className="mt-5" onClick={onBrowse}>
              浏览文件目录
            </Button>
          )}
        </div>
      </div>
    </div>
  );
}
