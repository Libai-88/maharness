import { useRef } from 'react';
import type { PDFDocumentProxy } from 'pdfjs-dist';
import { Button } from '@/components/ui/button';
import { Spinner } from '@/components/ui/spinner';
import type { Material } from '../../material-api';
import { PageCard } from './PdfPageCard';
import { usePdfToolbox } from './use-pdf-toolbox';

type Toolbox = ReturnType<typeof usePdfToolbox>;

function OptionsBar({ t }: { t: Toolbox }) {
  const inputRef = useRef<HTMLInputElement>(null);
  return (
    <div className="flex flex-wrap items-center gap-2 text-xs">
      <label className="flex items-center gap-1">
        <input type="checkbox" checked={t.pageNumbers} onChange={(e) => t.setPageNumbers(e.target.checked)} />
        页脚页码
      </label>
      <input
        className="rounded border bg-transparent px-2 py-1"
        placeholder="英文水印(可选)"
        value={t.watermark}
        maxLength={60}
        onChange={(e) => t.setWatermark(e.target.value)}
      />
      <input
        className="w-36 rounded border bg-transparent px-2 py-1"
        placeholder="范围如 1,3-5"
        value={t.rangeText}
        onChange={(e) => t.setRangeText(e.target.value)}
      />
      <Button
        type="button"
        variant="outline"
        size="sm"
        disabled={!t.rangeText.trim()}
        onClick={() => t.edit.applyRange(t.pdf?.numPages ?? t.items.length)}
      >
        按范围重排
      </Button>
      <input
        ref={inputRef}
        type="file"
        accept="application/pdf,.pdf"
        multiple
        className="hidden"
        onChange={(e) => t.io.pickFiles(e.target.files)}
      />
      <Button type="button" variant="outline" size="sm" onClick={() => inputRef.current?.click()}>
        追加本地 PDF
      </Button>
    </div>
  );
}

function MergedChips({ merged, onRemove }: { merged: Material[]; onRemove: (id: string) => void }) {
  if (!merged.length) return null;
  return (
    <div className="flex flex-wrap items-center gap-2 text-xs">
      <span className="opacity-70">合并顺序：当前 PDF →</span>
      {merged.map((m, i) => (
        <span key={m.id} className="rounded border px-1.5 py-0.5">
          {i + 2}. {m.name}
          <button type="button" className="ml-1 underline" onClick={() => onRemove(m.id)}>
            移除
          </button>
        </span>
      ))}
    </div>
  );
}

function Grid({ t }: { t: Toolbox }) {
  return (
    <>
      <div className="pdf-toolbox-grid grid max-h-80 grid-cols-2 gap-2 overflow-auto pr-1 sm:grid-cols-3 md:grid-cols-4">
        {t.items.slice(0, t.visibleCount).map((item, index) => (
          <PageCard
            key={item.uid}
            item={item}
            index={index}
            total={t.items.length}
            pdf={t.pdf as PDFDocumentProxy | undefined}
            checked={t.selected.has(item.uid)}
            onCheck={t.edit.checkUid}
            onMove={t.edit.move}
            onDragStart={t.setDragFrom}
            onDropOn={t.edit.dropOn}
          />
        ))}
      </div>
      {t.items.length > t.visibleCount && (
        <Button type="button" variant="outline" size="sm" onClick={t.more}>
          加载更多缩略图（已显示 {t.visibleCount} / {t.items.length}）
        </Button>
      )}
    </>
  );
}

export default function PdfPagesPanel({
  material,
  onClose,
  onCreated,
}: {
  material: Material;
  onClose: () => void;
  onCreated: (m: Material) => void;
}) {
  const t = usePdfToolbox(material, onCreated);
  return (
    <section className="pdf-toolbox-panel flex flex-col gap-3 rounded-lg border p-3" aria-label="PDF 页面工具箱">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <p className="text-sm font-semibold">PDF 页面工具箱</p>
          <p className="text-xs opacity-70">拖拽或点箭头重排，勾选后旋转/删除。全部操作另存为新材料，绝不修改原 PDF。</p>
        </div>
        <Button type="button" variant="ghost" size="sm" onClick={onClose}>
          收起
        </Button>
      </div>
      {(t.error || t.localError) && <p className="text-xs text-red-500">{t.localError || t.error}</p>}
      <div className="flex flex-wrap items-center gap-1.5 text-xs">
        <Button type="button" variant="outline" size="sm" onClick={t.edit.selectAll}>
          全选
        </Button>
        <Button type="button" variant="outline" size="sm" onClick={t.edit.clear}>
          清空
        </Button>
        <Button type="button" variant="outline" size="sm" onClick={t.edit.rotateSelected}>
          旋转选中页 90°（{t.selected.size}）
        </Button>
        <Button type="button" variant="outline" size="sm" onClick={t.edit.toggleDeleteSelected}>
          删除/恢复选中（共 {t.items.length} 页）
        </Button>
      </div>
      <OptionsBar t={t} />
      <MergedChips merged={t.merged} onRemove={t.edit.removeMerged} />
      {!t.pdf && <Spinner />}
      <Grid t={t} />
      <div className="flex flex-wrap items-center justify-end gap-2">
        <Button type="button" size="sm" disabled={t.busy || !t.items.length} onClick={t.io.submitReorder}>
          {t.busy ? '正在生成…' : '另存整理后的新 PDF'}
        </Button>
        {t.merged.length > 0 && (
          <Button type="button" variant="secondary" size="sm" disabled={t.busy} onClick={t.io.submitMerge}>
            合并当前文件与 {t.merged.length} 个追加文件
          </Button>
        )}
      </div>
    </section>
  );
}
