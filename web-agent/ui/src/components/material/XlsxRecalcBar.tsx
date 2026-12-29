import { useState } from 'react';
import { materialApi, type Material, type XlsxRecalcSummary } from '../../material-api';

function summaryText(report: XlsxRecalcSummary): string {
  const parts = [`重算 ${report.formulaCount} 个公式`, `已更新缓存 ${report.updated}`];
  if (report.errorCount) parts.push(`错误值 ${report.errorCount}（已按规范标记）`);
  if (report.unsupportedCount) parts.push(`引擎未支持 ${report.unsupportedCount}（保留原公式交由 Office 打开时重算）`);
  if (report.circularCount) parts.push(`循环引用 ${report.circularCount}`);
  return parts.join(' · ');
}

export default function XlsxRecalcBar({ material, onCreated }: { material: Material; onCreated: (m: Material) => void }) {
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState('');
  const [error, setError] = useState('');

  const run = async () => {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      const res = await materialApi.recalcXlsx(material.id, material.version);
      onCreated(res.material);
      setNote(`${summaryText(res.report)} · 已另存为新副本，原件未改动（${res.report.durationMs} ms）`);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <section
      className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-border/60 bg-muted/30 px-3 py-2"
      aria-label="表格公式重算"
    >
      <div className="flex flex-col gap-1 text-xs text-muted-foreground">
        <span>表格公式依赖本地缓存值，改数后可在下方预览查看最新结果。</span>
        {note && (
          <span data-testid="xlsx-recalc-result" className="text-foreground">
            {note}
          </span>
        )}
        {error && (
          <span role="alert" className="text-destructive">
            公式重算失败：{error}
          </span>
        )}
      </div>
      <button
        type="button"
        data-testid="xlsx-recalc-button"
        className="rounded border px-2.5 py-1 text-xs font-medium hover:bg-accent disabled:opacity-50"
        disabled={busy}
        onClick={() => void run()}
      >
        {busy ? '正在本地重算…' : '重算公式（另存副本）'}
      </button>
    </section>
  );
}
