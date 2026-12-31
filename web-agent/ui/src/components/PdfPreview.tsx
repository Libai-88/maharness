import { useEffect, useRef } from 'react';
import { GlobalWorkerOptions } from 'pdfjs-dist';
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import type { Material } from '../material-api';
import { Button } from '@/components/ui/button';
import { Spinner } from '@/components/ui/spinner';
import { pageCursor } from './material/material-utils';
import { usePdfDocument } from './material/usePdfDocument';

GlobalWorkerOptions.workerSrc = workerUrl;

function PdfPager({
  page,
  hasPdf,
  numPages,
  setPage,
}: {
  page: number;
  hasPdf: boolean;
  numPages?: number;
  setPage: React.Dispatch<React.SetStateAction<number>>;
}) {
  const cursor = pageCursor(page, numPages);
  return (
    <div className="mat-pdf-bar">
      <Button variant="outline" size="sm" className="mat-pdf-step" disabled={!hasPdf || page <= 1} onClick={() => setPage((p) => p - 1)}>
        上一页
      </Button>
      <div className="mat-pdf-readout">
        <span aria-live="polite" className="mat-pdf-count">
          {page} / {numPages ?? '…'}
        </span>
        <span className="mat-pdf-track" aria-hidden="true">
          {cursor && <span className="mat-pdf-cursor" style={{ left: `${cursor.left}%`, width: `${cursor.width}%` }} />}
        </span>
      </div>
      <Button
        variant="outline"
        size="sm"
        className="mat-pdf-step"
        disabled={!hasPdf || page >= (numPages ?? 0)}
        onClick={() => setPage((p) => p + 1)}
      >
        下一页
      </Button>
    </div>
  );
}

export default function PdfPreview({ material, initialPage = 1 }: { material: Material; initialPage?: number }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const { pdf, page, setPage, setError, error } = usePdfDocument(material, initialPage);
  useEffect(() => {
    if (!pdf || !canvas.current) return;
    let alive = true;
    let cancel: (() => void) | undefined;
    void pdf
      .getPage(page)
      .then((item) => {
        if (!alive || !canvas.current) return;
        const viewport = item.getViewport({ scale: 1.25 });
        const element = canvas.current;
        element.width = viewport.width;
        element.height = viewport.height;
        const context = element.getContext('2d');
        if (!context) return;
        const task = item.render({ canvasContext: context, viewport });
        cancel = () => task.cancel();
        return task.promise;
      })
      .catch((error) => {
        if (alive && error?.name !== 'RenderingCancelledException') setError(String(error));
      });
    return () => {
      alive = false;
      cancel?.();
    };
  }, [pdf, page, setError]);
  return (
    <section className="mat-pdf flex flex-col items-center gap-3" aria-label="PDF 原页预览">
      {error && (
        <p role="alert" className="mat-pdf-error">
          {error}
        </p>
      )}
      {!pdf && !error && <Spinner />}
      <div className="mat-pdf-stage">
        <canvas ref={canvas} className="mat-pdf-canvas h-auto max-w-full" aria-label={`PDF 第 ${page} 页`} />
      </div>
      <PdfPager page={page} hasPdf={!!pdf} numPages={pdf?.numPages} setPage={setPage} />
    </section>
  );
}
