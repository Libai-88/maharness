import { useState } from 'react';
import { toast } from 'sonner';
import { materialApi, type MaterialCapabilities } from '../../material-api';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';

function LocalImportForm({
  sourceDir,
  disabled,
  onSourceDir,
  onSubmit,
}: {
  sourceDir: string;
  disabled: boolean;
  onSourceDir: (value: string) => void;
  onSubmit: (path: string) => void;
}) {
  return (
    <form
      className="flex flex-wrap items-center gap-2"
      onSubmit={(event) => {
        event.preventDefault();
        if (sourceDir.trim()) onSubmit(sourceDir.trim());
      }}
    >
      <Input
        aria-label="本地模型目录"
        className="min-w-60 flex-1"
        placeholder="可选：已有模型目录的绝对路径（离线导入）"
        value={sourceDir}
        onChange={(event) => onSourceDir(event.target.value)}
      />
      <Button type="submit" size="sm" variant="outline" disabled={disabled || !sourceDir.trim()}>
        从本地导入
      </Button>
    </form>
  );
}

export default function OcrBuiltinModels({ state, onRefresh }: { state?: MaterialCapabilities; onRefresh?: () => Promise<void> }) {
  const [installing, setInstalling] = useState(false);
  const [sourceDir, setSourceDir] = useState('');
  const [error, setError] = useState('');
  const installed = Boolean(state?.ocr.builtin?.installed);
  const modelDir = state?.ocr.builtin?.modelDir || state?.ocr.config.modelDir || '本机数据盘 ocr-models 目录';

  const runInstall = async (localPath?: string) => {
    setInstalling(true);
    setError('');
    try {
      await materialApi.installOcrModels(localPath);
      if (onRefresh) await onRefresh();
      toast.success(
        localPath ? '内置 OCR 模型已从本地导入并通过 SHA-256 校验' : '内置 RapidOCR 中文模型安装完成，图片与扫描 PDF 可直接识别',
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setInstalling(false);
    }
  };

  return (
    <section aria-label="内置 OCR 模型" className="flex flex-col gap-3 rounded-lg border p-4" data-testid="ocr-builtin-models">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 className="text-sm font-semibold">内置 RapidOCR 中文模型（零外部依赖）</h3>
          <p className="text-xs text-muted-foreground">基于 RapidAI PP-OCRv4 与 onnxruntime-node（Apache-2.0），识别结果带行级四点坐标。</p>
        </div>
        <span
          className={`rounded-full px-2.5 py-1 text-xs ${installed ? 'bg-emerald-500/15 text-emerald-700' : 'bg-muted text-muted-foreground'}`}
        >
          {installed ? '已就绪' : '未安装'}
        </span>
      </div>
      <p className="text-xs break-all text-muted-foreground">模型目录：{modelDir}</p>
      <div className="flex flex-wrap items-center gap-2">
        <Button type="button" size="sm" disabled={installing} onClick={() => void runInstall()}>
          {installing ? '正在下载并校验…' : installed ? '校验并补全模型' : '一键下载内置模型（约 16 MB）'}
        </Button>
        <span className="text-xs text-muted-foreground">仅在点击后从官方 ModelScope 源下载，固定 SHA-256 校验，存于本机数据盘。</span>
      </div>
      <LocalImportForm sourceDir={sourceDir} disabled={installing} onSourceDir={setSourceDir} onSubmit={(p) => void runInstall(p)} />
      {error && (
        <p role="alert" className="settings-inline-error text-xs">
          {error}
        </p>
      )}
    </section>
  );
}
