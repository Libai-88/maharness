import { useState } from 'react';
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog';
import { cn } from '@/lib/utils';

/** 用户消息图片：缩略图点击放大预览。 */
export function MessageImages({ images, className }: { images?: string[]; className?: string }) {
  const [preview, setPreview] = useState<string | null>(null);
  if (!images?.length) return null;
  return (
    <>
      <div data-testid="msg-user-images" className={cn('flex flex-wrap gap-1.5', className)}>
        {images.map((url, index) => (
          <button
            // biome-ignore lint/suspicious/noArrayIndexKey: 历史消息图片没有独立 id，顺序与内容摘要共同定位
            key={`${index}-${url.slice(-12)}`}
            type="button"
            className="cursor-zoom-in overflow-hidden rounded-lg border border-border/60"
            aria-label={`查看图片 ${index + 1}`}
            onClick={() => setPreview(url)}
          >
            <img src={url} alt={`消息图片 ${index + 1}`} className="max-h-48 max-w-full object-contain" loading="lazy" />
          </button>
        ))}
      </div>
      <Dialog
        open={Boolean(preview)}
        onOpenChange={(open) => {
          if (!open) setPreview(null);
        }}
      >
        <DialogContent className="max-w-4xl sm:max-w-4xl">
          <DialogTitle className="sr-only">图片预览</DialogTitle>
          {preview && <img src={preview} alt="图片预览" className="max-h-[80dvh] w-full object-contain" />}
        </DialogContent>
      </Dialog>
    </>
  );
}
