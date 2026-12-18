import { useEffect, useState } from 'react';
import { getDocument, type PDFDocumentProxy } from 'pdfjs-dist';
import { materialApi, type Material } from '../../material-api';

/** 读取 PDF 原件并建立页游标：文档加载、错误与初始页钳制都收在这个 hook 里 */
export function usePdfDocument(material: Material, initialPage: number) {
  const [pdf, setPdf] = useState<PDFDocumentProxy>();
  const [page, setPage] = useState(initialPage);
  const [error, setError] = useState('');
  useEffect(() => {
    setPdf(undefined);
    setError('');
    let alive = true;
    let document: PDFDocumentProxy | undefined;
    void materialApi
      .blob(material)
      .then((blob) => blob.arrayBuffer())
      .then(async (data) => {
        const task = getDocument({ data: new Uint8Array(data), isEvalSupported: false, useSystemFonts: true });
        document = await task.promise;
        if (alive) {
          setPdf(document);
          setPage(Math.min(Math.max(1, initialPage), document.numPages));
        } else await document.destroy();
      })
      .catch((error) => {
        if (alive) setError(String(error));
      });
    return () => {
      alive = false;
      void document?.destroy();
    };
  }, [material, initialPage]);
  return { pdf, page, setPage, setError, error };
}
