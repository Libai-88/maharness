import { lazy, Suspense, useEffect, useRef, useState, type RefObject } from 'react';
import { cn } from 'cn';
import { materialApi, type DocumentContent, type Material } from '../../material-api';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Spinner } from '@/components/ui/spinner';
import { MaterialActions } from './MaterialActions';
import { MaterialPaper } from './MaterialPaper';
import { clampQuote } from './material-utils';
import './material-theme.css';

const PdfPreview = lazy(() => import('../PdfPreview'));
const PdfPagesPanel = lazy(() => import('./PdfPagesPanel'));

function useMaterialPreview(material: Material, focusBlock?: string) {
  const [content, setContent] = useState<DocumentContent>();
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  useEffect(() => {
    let alive = true;
    setContent(undefined);
    setError('');
    void materialApi
      .preview(material, 0, focusBlock)
      .then((value) => {
        if (alive) setContent(value);
      })
      .catch((error) => {
        if (alive) setError(String(error));
      });
    return () => {
      alive = false;
    };
  }, [material.id, material.version, focusBlock]);
  useEffect(() => {
    if (content && focusBlock) root.current?.querySelector(`[data-block="${CSS.escape(focusBlock)}"]`)?.scrollIntoView({ block: 'center' });
  }, [content, focusBlock]);
  const more = async () => {
    if (!content || content.nextOffset === undefined) return;
    setLoading(true);
    try {
      const next = await materialApi.preview(material, content.nextOffset);
      setContent({ ...next, blocks: [...content.blocks, ...next.blocks] });
    } catch (error) {
      setError(String(error));
    } finally {
      setLoading(false);
    }
  };
  return { content, error, loading, root, more };
}

/** 读取 .mat-paper 内当前选区长度（按 8000 字截断口径），用于「已选 N 字」读数 */
function useSelectedChars(root: RefObject<HTMLDivElement | null>) {
  const [selectedChars, setSelectedChars] = useState(0);
  useEffect(() => {
    const update = () => {
      const selection = window.getSelection();
      const inside = Boolean(selection?.anchorNode && root.current?.contains(selection.anchorNode));
      const next = inside ? clampQuote(selection?.toString() ?? '').length : 0;
      setSelectedChars((prev) => (prev === next ? prev : next));
    };
    document.addEventListener('selectionchange', update);
    return () => document.removeEventListener('selectionchange', update);
  }, [root]);
  return selectedChars;
}

function PdfToolboxSection({ material, onCreated }: { material: Material; onCreated: (m: Material) => void }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <div className="flex justify-end">
        <button type="button" className="rounded border px-2 py-1 text-xs" onClick={() => setOpen((v) => !v)}>
          {open ? '关闭 PDF 页面工具箱' : '打开 PDF 页面工具箱'}
        </button>
      </div>
      {open && (
        <Suspense fallback={<Spinner />}>
          <PdfPagesPanel material={material} onClose={() => setOpen(false)} onCreated={onCreated} />
        </Suspense>
      )}
    </>
  );
}

export default function MaterialViewer({
  material,
  focusBlock,
  page,
  onUse,
  embedded = false,
}: {
  material: Material;
  focusBlock?: string;
  page?: number;
  onUse?: (material: Material, quote?: string) => void;
  embedded?: boolean;
}) {
  const [created, setCreated] = useState<Material | null>(null);
  const materialId = material.id;
  useEffect(() => setCreated(null), [materialId]);
  const active = created ?? material;
  const { content, error, loading, root, more } = useMaterialPreview(active, focusBlock);
  const selectedChars = useSelectedChars(root);
  const applySelection = () => {
    const selection = window.getSelection();
    const selected = selection?.anchorNode && root.current?.contains(selection.anchorNode) ? clampQuote(selection.toString()) : '';
    onUse?.(active, selected || undefined);
  };
  return (
    <div
      ref={root}
      className={cn('mat-paper flex min-h-0 flex-1 flex-col gap-3 overflow-auto', embedded ? 'p-0' : 'p-4')}
      data-testid="material-viewer"
      data-embedded={embedded ? '1' : undefined}
    >
      {active.format === 'pdf' && <PdfToolboxSection material={active} onCreated={setCreated} />}
      <MaterialActions material={active} embedded={embedded} onUse={onUse ? applySelection : undefined} selectedChars={selectedChars} />
      {error && (
        <Alert variant="destructive" className="mat-error">
          <AlertTitle>文件预览失败</AlertTitle>
          <AlertDescription>{error}。可重新选择当前版本，或在本地应用中打开文件。</AlertDescription>
        </Alert>
      )}
      {active.format === 'pdf' && (
        <Suspense fallback={<Spinner />}>
          <PdfPreview key={`${active.id}:${page}`} material={active} initialPage={page} />
        </Suspense>
      )}
      {!content && !error && (
        <div className="mat-loading grid min-h-24 flex-1 place-items-center">
          <Spinner />
        </div>
      )}
      {content && <MaterialPaper content={content} loading={loading} onMore={() => void more()} />}
    </div>
  );
}
