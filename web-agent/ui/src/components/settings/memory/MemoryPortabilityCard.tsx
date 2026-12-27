import { useState } from 'react';
import { Download, RefreshCw, Upload } from 'lucide-react';
import { toast } from 'sonner';
import type { MemoryImportResponseWire } from '@/generated/contracts';
import { memoryApi } from '@/memory-api';
import { Notice } from '@/components/settings-common';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import MemoryImportDialog from './MemoryImportDialog';
import { memoryErrorMessage } from './useMemoryAdmin';

function saveFile(filename: string, content: string, contentType: string): void {
  const blob = new Blob([content], { type: contentType || 'application/octet-stream' });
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

function PortabilityActions({ onImport }: { onImport: () => void }) {
  const [exporting, setExporting] = useState<'json' | 'markdown' | null>(null);
  const [error, setError] = useState('');
  const exportMemory = async (format: 'json' | 'markdown') => {
    setExporting(format);
    setError('');
    try {
      const file = await memoryApi.exportMemory(format);
      saveFile(file.filename, file.content, file.contentType);
      toast.success(`已导出 ${file.filename}`);
    } catch (reason) {
      setError(memoryErrorMessage(reason));
    } finally {
      setExporting(null);
    }
  };
  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center gap-2">
        {(['json', 'markdown'] as const).map((format) => (
          <Button
            key={format}
            type="button"
            size="sm"
            variant="outline"
            disabled={exporting !== null}
            aria-label={format === 'json' ? '导出 JSON' : '导出 Markdown'}
            onClick={() => void exportMemory(format)}
          >
            {exporting === format ? <RefreshCw className="animate-spin" /> : <Download data-icon="inline-start" />}
            {format === 'json' ? '导出 JSON' : '导出 Markdown'}
          </Button>
        ))}
        <Button type="button" size="sm" variant="outline" aria-label="导入记忆…" onClick={onImport}>
          <Upload data-icon="inline-start" />
          导入记忆…
        </Button>
      </div>
      {error && <Notice ok={false}>{error}</Notice>}
    </div>
  );
}

interface Props {
  onApplied: (result: MemoryImportResponseWire) => Promise<void>;
}

export default function MemoryPortabilityCard({ onApplied }: Props) {
  const [importOpen, setImportOpen] = useState(false);
  return (
    <Card className="settings-card" data-testid="memory-portability-card">
      <CardHeader>
        <CardTitle>备份、导出与导入</CardTitle>
        <CardDescription>
          导出包含全部长期记忆、核心记忆块与 SHA-256 完整性校验的原生 JSON 备份，或生成便于人工审阅的 Markdown； 导入支持原生备份与 Mem0
          导出格式，可先预览冲突、配额与逐项去留再确认写入。
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-3">
        <PortabilityActions onImport={() => setImportOpen(true)} />
        <p className="text-[11px] leading-relaxed text-muted-foreground">
          JSON 导出可直接在其他 maharness 实例导入；导入前会先给出预览，不会覆盖或撤销未确认的变更。
        </p>
      </CardContent>
      <MemoryImportDialog open={importOpen} onClose={() => setImportOpen(false)} onApplied={onApplied} />
    </Card>
  );
}
