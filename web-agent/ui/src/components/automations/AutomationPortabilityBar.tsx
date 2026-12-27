import { useState } from 'react';
import { Download, RefreshCw, Upload } from 'lucide-react';
import { toast } from 'sonner';
import { automationApi } from '../../automation-api';
import type { AutomationImportResult } from '../../automation-import-types';
import { Notice } from '../settings-common';
import { Button } from '../ui/button';
import AutomationImportDialog from './AutomationImportDialog';

function saveFile(filename: string, content: string, contentType: string): void {
  const blob = new Blob([content], { type: contentType || 'application/json' });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  anchor.style.display = 'none';
  document.body.append(anchor);
  anchor.click();
  anchor.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function messageOf(reason: unknown): string {
  return reason instanceof Error && reason.message ? reason.message : '导出失败，请稍后重试';
}

export default function AutomationPortabilityBar({ onImported }: { onImported: () => Promise<void> }) {
  const [dialogOpen, setDialogOpen] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [error, setError] = useState('');

  const exportAll = async () => {
    setExporting(true);
    setError('');
    try {
      const file = await automationApi.exportAutomations();
      saveFile(file.filename, file.content, file.contentType);
      toast.success(`已导出 ${file.filename}`);
    } catch (reason) {
      setError(messageOf(reason));
    } finally {
      setExporting(false);
    }
  };

  const handleImported = async (result: AutomationImportResult) => {
    await onImported();
    if (result.automations.length > 0) setError('');
  };

  return (
    <div
      data-testid="automation-portability-bar"
      className="flex flex-col gap-2 rounded-2xl border border-border/70 bg-card/60 px-4 py-3 text-xs sm:flex-row sm:items-center"
    >
      <p className="min-w-0 text-muted-foreground">
        迁移与备份：导出全部自动化配置（含 SHA-256 校验），或从导出包导入并逐项处理冲突；导入项一律进入待确认草稿。
      </p>
      <div className="flex flex-wrap items-center gap-2 sm:ml-auto">
        <Button type="button" size="xs" variant="outline" disabled={exporting} aria-label="导出全部自动化" onClick={() => void exportAll()}>
          {exporting ? <RefreshCw className="animate-spin" /> : <Download data-icon="inline-start" />}
          导出全部
        </Button>
        <Button type="button" size="xs" variant="outline" aria-label="导入自动化…" onClick={() => setDialogOpen(true)}>
          <Upload data-icon="inline-start" />
          导入…
        </Button>
      </div>
      {error && (
        <div className="w-full sm:order-last">
          <Notice ok={false}>{error}</Notice>
        </div>
      )}
      <AutomationImportDialog open={dialogOpen} onClose={() => setDialogOpen(false)} onImported={handleImported} />
    </div>
  );
}
