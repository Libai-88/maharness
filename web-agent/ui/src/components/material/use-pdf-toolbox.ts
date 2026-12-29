import { useEffect, useState } from 'react';
import { toast } from 'sonner';
import { materialApi, type Material, type PdfPagesRequest } from '../../material-api';
import { usePdfDocument } from './usePdfDocument';
import {
  MAX_THUMB_BATCH,
  applyRangeAsOrder,
  buildReorderSpec,
  initPageItems,
  movePageItem,
  rotateItems,
  toggleRemoved,
  type PageItem,
} from './pdf-pages-plan';

interface StateBag {
  items: PageItem[];
  selected: Set<string>;
  merged: Material[];
  rangeText: string;
  watermark: string;
  pageNumbers: boolean;
  dragFrom: number | null;
  setItems: React.Dispatch<React.SetStateAction<PageItem[]>>;
  setSelected: React.Dispatch<React.SetStateAction<Set<string>>>;
  setMerged: React.Dispatch<React.SetStateAction<Material[]>>;
  setRangeText: (v: string) => void;
  setWatermark: (v: string) => void;
  setPageNumbers: (v: boolean) => void;
  setDragFrom: (v: number | null) => void;
  setLocalError: (v: string) => void;
}

function mergeSpecOf(ids: string[], watermark: string, pageNumbers: boolean): PdfPagesRequest {
  return {
    operation: 'merge',
    sourceIds: ids,
    ...(watermark ? { watermarkText: watermark } : {}),
    ...(pageNumbers ? { pageNumbers: true } : {}),
  };
}

async function uploadMergeFiles(existing: number, files: FileList | null): Promise<Material[]> {
  if (!files?.length) return [];
  const list: Material[] = [];
  for (const file of Array.from(files).slice(0, Math.max(0, 9 - existing))) {
    if (!file.name.toLowerCase().endsWith('.pdf')) throw new Error('追加合并的文件必须是 PDF');
    list.push(await materialApi.upload(file));
  }
  return list;
}

function makeEditActions(s: StateBag) {
  return {
    selectAll: () => s.setSelected(new Set(s.items.map((i) => i.uid))),
    clear: () => s.setSelected(new Set()),
    rotateSelected: () => s.setItems((prev) => rotateItems(prev, s.selected, 90)),
    toggleDeleteSelected: () => s.setItems((prev) => toggleRemoved(prev, s.selected)),
    applyRange: (pageCount: number) => {
      try {
        s.setItems(applyRangeAsOrder(s.rangeText, pageCount));
        s.setLocalError('');
      } catch (err) {
        s.setLocalError(err instanceof Error ? err.message : String(err));
      }
    },
    checkUid: (uid: string) =>
      s.setSelected((prev) => {
        const next = new Set(prev);
        if (next.has(uid)) next.delete(uid);
        else next.add(uid);
        return next;
      }),
    move: (from: number, to: number) => s.setItems((prev) => movePageItem(prev, from, to)),
    dropOn: (target: number) => {
      if (s.dragFrom !== null) s.setItems((prev) => movePageItem(prev, s.dragFrom as number, target));
      s.setDragFrom(null);
    },
    removeMerged: (id: string) => s.setMerged((prev) => prev.filter((m) => m.id !== id)),
  };
}

function makeIoActions(
  s: StateBag,
  pageNumbers: boolean,
  watermark: string,
  items: PageItem[],
  runSubmit: (spec: PdfPagesRequest) => void,
  setBusy: (b: boolean) => void,
  merged: Material[],
) {
  return {
    pickFiles: (files: FileList | null) =>
      void (async () => {
        try {
          const added = await uploadMergeFiles(merged.length, files);
          s.setMerged((prev) => [...prev, ...added].slice(0, 9));
          s.setLocalError('');
        } catch (err) {
          s.setLocalError(err instanceof Error ? err.message : String(err));
        }
      })(),
    submitReorder: () => runSubmit(buildReorderSpec(items, { watermarkText: watermark, pageNumbers })),
    submitMerge: () =>
      runSubmit(
        mergeSpecOf(
          merged.map((m) => m.id),
          watermark,
          pageNumbers,
        ),
      ),
    setBusy,
  };
}

export function usePdfToolbox(material: Material, onCreated: (m: Material) => void) {
  const { pdf, error } = usePdfDocument(material, 1);
  const [items, setItems] = useState<PageItem[]>([]);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [visibleCount, setVisibleCount] = useState(MAX_THUMB_BATCH);
  const [dragFrom, setDragFrom] = useState<number | null>(null);
  const [rangeText, setRangeText] = useState('');
  const [watermark, setWatermark] = useState('');
  const [pageNumbers, setPageNumbers] = useState(false);
  const [merged, setMerged] = useState<Material[]>([]);
  const [busy, setBusy] = useState(false);
  const [localError, setLocalError] = useState('');

  useEffect(() => {
    if (pdf) {
      setItems(initPageItems(pdf.numPages));
      setSelected(new Set());
    }
  }, [pdf]);

  const runSubmit = (spec: PdfPagesRequest) => {
    setBusy(true);
    setLocalError('');
    void materialApi
      .editPdfPages(material.id, { ...spec, version: material.version })
      .then((res) => {
        toast.success(`已生成 ${res.pageCount} 页新 PDF，原文件未改动`);
        onCreated(res.material);
      })
      .catch((err: unknown) => setLocalError(err instanceof Error ? err.message : String(err)))
      .finally(() => setBusy(false));
  };

  const values = { items, selected, merged, rangeText, watermark, pageNumbers, dragFrom };
  const setters = { setItems, setSelected, setMerged, setRangeText, setWatermark, setPageNumbers, setDragFrom, setLocalError };
  const edit = makeEditActions({ ...values, ...setters });
  const io = makeIoActions({ ...values, ...setters }, pageNumbers, watermark, items, runSubmit, setBusy, merged);
  const view = { pdf, error, items, selected, merged, rangeText, watermark, pageNumbers, visibleCount, busy, localError };
  const controls = { setWatermark, setRangeText, setPageNumbers, setDragFrom };
  const more = () => setVisibleCount((n) => n + MAX_THUMB_BATCH);
  return { ...view, edit, io, ...controls, more };
}
