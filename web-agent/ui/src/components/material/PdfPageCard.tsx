import { useEffect, useRef } from 'react';
import type { PDFDocumentProxy } from 'pdfjs-dist';
import { Button } from '@/components/ui/button';
import type { PageItem } from './pdf-pages-plan';

function Thumb({ pdf, page }: { pdf?: PDFDocumentProxy; page: number }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    if (!pdf || !ref.current) return;
    let alive = true;
    let task: { cancel: () => void; promise: Promise<unknown> } | undefined;
    void pdf.getPage(page).then((item) => {
      if (!alive || !ref.current) return;
      const viewport = item.getViewport({ scale: 0.3 });
      const canvas = ref.current;
      canvas.width = viewport.width;
      canvas.height = viewport.height;
      const ctx = canvas.getContext('2d');
      if (!ctx) return;
      task = item.render({ canvasContext: ctx, viewport });
      task.promise.catch(() => undefined);
    });
    return () => {
      alive = false;
      task?.cancel();
    };
  }, [pdf, page]);
  return <canvas ref={ref} className="pdf-toolbox-thumb rounded border" aria-label={`原第 ${page} 页缩略图`} />;
}

export interface PageCardProps {
  item: PageItem;
  index: number;
  total: number;
  pdf?: PDFDocumentProxy;
  checked: boolean;
  onCheck: (uid: string) => void;
  onMove: (from: number, to: number) => void;
  onDragStart: (index: number) => void;
  onDropOn: (index: number) => void;
}

export function PageCard({ item, index, total, pdf, checked, onCheck, onMove, onDragStart, onDropOn }: PageCardProps) {
  return (
    <>
      {/* biome-ignore lint/a11y/noStaticElementInteractions: 拖拽为辅助增强，键盘移动由「前移一页/后移一页」按钮提供等价操作 */}
      <div
        draggable
        onDragStart={() => onDragStart(index)}
        onDragOver={(e) => e.preventDefault()}
        onDrop={() => onDropOn(index)}
        className={`pdf-toolbox-card flex flex-col gap-1.5 rounded-md border p-2 ${item.removed ? 'opacity-45' : ''}`}
        data-testid={`pdf-page-card-${index}`}
      >
        <label className="flex items-center gap-1.5 text-xs">
          <input type="checkbox" checked={checked} onChange={() => onCheck(item.uid)} aria-label={`选择第 ${index + 1} 张`} />
          <span>
            {index + 1} · 原页 {item.sourcePage}
          </span>
        </label>
        <div className="pdf-toolbox-thumb-wrap flex min-h-20 items-center justify-center">
          <Thumb pdf={pdf} page={item.sourcePage} />
        </div>
        <div className="flex items-center justify-between text-[11px]">
          <span>
            {item.rotation ? `${item.rotation}°` : '原角'}
            {item.removed ? ' · 删' : ''}
          </span>
          <div className="flex gap-1">
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={index === 0}
              onClick={() => onMove(index, index - 1)}
              aria-label="前移一页"
            >
              ←
            </Button>
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={index >= total - 1}
              onClick={() => onMove(index, index + 1)}
              aria-label="后移一页"
            >
              →
            </Button>
          </div>
        </div>
      </div>
    </>
  );
}
