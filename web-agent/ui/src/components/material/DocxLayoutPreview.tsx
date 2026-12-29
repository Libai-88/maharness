import { useEffect, useState } from 'react';
import { renderAsync } from 'docx-preview';
import { materialApi, type Material } from '../../material-api';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Spinner } from '@/components/ui/spinner';
import { buildDocxLayoutSrcDoc } from './docx-layout-sanitize';

const MIN_FRAME_HEIGHT = 520;
const MAX_FRAME_HEIGHT = 60_000;

async function renderDocxToSrcDoc(material: Material): Promise<string> {
  const blob = await materialApi.blob(material);
  const body = document.createElement('div');
  const styles = document.createElement('div');
  await renderAsync(await blob.arrayBuffer(), body, styles, {
    breakPages: true,
    renderHeaders: true,
    renderFooters: true,
    renderFootnotes: true,
    renderEndnotes: true,
    renderComments: true,
    useBase64URL: true,
  });
  return buildDocxLayoutSrcDoc(body.innerHTML, styles.textContent ?? '');
}

function measureFrame(event: React.SyntheticEvent<HTMLIFrameElement>): number {
  const doc = event.currentTarget.contentDocument;
  if (!doc) return MIN_FRAME_HEIGHT;
  const height = Math.ceil(doc.documentElement.scrollHeight || doc.body?.scrollHeight || MIN_FRAME_HEIGHT);
  return Math.min(MAX_FRAME_HEIGHT, Math.max(MIN_FRAME_HEIGHT, height + 24));
}

function LayoutIframe({ srcDoc, frameHeight, onHeight }: { srcDoc: string; frameHeight: number; onHeight: (px: number) => void }) {
  return (
    <iframe
      title="DOCX 原版式预览"
      className="docx-layout-frame w-full rounded-lg border"
      sandbox="allow-same-origin"
      srcDoc={srcDoc}
      style={{ height: `${frameHeight}px` }}
      onLoad={(event) => onHeight(measureFrame(event))}
    />
  );
}

export default function DocxLayoutPreview({ material }: { material: Material }) {
  const [srcDoc, setSrcDoc] = useState('');
  const [frameHeight, setFrameHeight] = useState(MIN_FRAME_HEIGHT);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let alive = true;
    setLoading(true);
    setError('');
    setSrcDoc('');
    void renderDocxToSrcDoc(material)
      .then((html) => {
        if (alive) setSrcDoc(html);
      })
      .catch((err) => {
        if (alive) setError(err instanceof Error ? err.message : String(err));
      })
      .finally(() => {
        if (alive) setLoading(false);
      });
    return () => {
      alive = false;
    };
  }, [material]);

  return (
    <div className="docx-layout-preview" data-testid="docx-layout-preview">
      {loading && (
        <div className="docx-layout-loading grid min-h-40 place-items-center">
          <Spinner />
          <span className="sr-only">正在渲染 DOCX 原版式…</span>
        </div>
      )}
      {error && (
        <Alert variant="destructive" className="mat-error">
          <AlertTitle>原版式渲染失败</AlertTitle>
          <AlertDescription>{error}。可切换到「结构化分块」继续查看文字与表格。</AlertDescription>
        </Alert>
      )}
      {srcDoc && !loading && <LayoutIframe srcDoc={srcDoc} frameHeight={frameHeight} onHeight={setFrameHeight} />}
    </div>
  );
}
