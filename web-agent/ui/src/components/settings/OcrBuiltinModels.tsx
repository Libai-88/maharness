import { useEffect, useState } from 'react';
import { toast } from 'sonner';
import { materialApi, type MaterialCapabilities, type OcrRuntimeInfo } from '../../material-api';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';

type OcrEngine = 'auto' | 'builtin' | 'external';
type BusyAction = '' | 'config' | 'stop' | 'uninstall';

const STOPPED_RUNTIME: OcrRuntimeInfo = {
  state: 'stopped',
  running: false,
  pid: null,
  modelDir: null,
  rssBytes: 0,
  rssMb: 0,
  activeJobs: 0,
  jobsCompleted: 0,
  idleMs: null,
  idleRemainingMs: null,
  startedAt: null,
};

const selectClass =
  'h-8 rounded-md border bg-background px-2 text-xs focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring';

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

function runtimeStatusText(runtime: OcrRuntimeInfo): string {
  if (!runtime.running) return '子进程未运行 · 0 内存占用';
  const rssText = runtime.rssMb > 0 ? `内存约 ${runtime.rssMb} MB` : '常驻内存就绪';
  if (runtime.state === 'busy') return `正在识别中（${runtime.activeJobs} 个任务）${runtime.rssMb > 0 ? ` · ${rssText}` : ''}`;
  const remainSec = runtime.idleRemainingMs !== null ? Math.max(0, Math.ceil(runtime.idleRemainingMs / 1000)) : null;
  const remainText = remainSec !== null && remainSec > 0 ? ` · 约 ${remainSec}s 后自动释放` : '';
  return `空闲常驻 · ${rssText}${remainText}`;
}

function OcrRuntimePanel({ runtime, busy, onStop }: { runtime: OcrRuntimeInfo; busy: boolean; onStop: () => void }) {
  const tone = !runtime.running
    ? 'bg-muted/60 text-muted-foreground'
    : runtime.state === 'busy'
      ? 'bg-amber-500/15 text-amber-800 dark:text-amber-300'
      : 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-300';
  return (
    <div
      className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-dashed p-2.5 text-xs"
      data-testid="ocr-runtime-panel"
    >
      <div className="flex flex-wrap items-center gap-2">
        <span className={`rounded-full px-2 py-0.5 ${tone}`} data-testid="ocr-runtime-state">
          {runtime.running ? (runtime.state === 'busy' ? '识别中' : '空闲常驻') : '未运行'}
        </span>
        <span data-testid="ocr-runtime-text">{runtimeStatusText(runtime)}</span>
        {runtime.running && runtime.pid ? <span className="text-muted-foreground">PID {runtime.pid}</span> : null}
      </div>
      <Button type="button" size="sm" variant="outline" disabled={!runtime.running || busy} onClick={onStop} data-testid="ocr-stop-process">
        立即释放内存
      </Button>
    </div>
  );
}

function OcrRuntimeControls({
  engine,
  idleMs,
  disabled,
  onEngineChange,
  onIdleChange,
}: {
  engine: OcrEngine;
  idleMs: number;
  disabled: boolean;
  onEngineChange: (engine: OcrEngine) => void;
  onIdleChange: (idleMs: number) => void;
}) {
  return (
    <div className="flex flex-wrap items-center gap-x-6 gap-y-2 text-xs">
      <div className="flex items-center gap-2">
        <label htmlFor="ocr-engine-select">引擎模式</label>
        <select
          id="ocr-engine-select"
          className={selectClass}
          value={engine}
          disabled={disabled}
          onChange={(event) => onEngineChange(event.target.value as OcrEngine)}
        >
          <option value="auto">自动（优先内置）</option>
          <option value="builtin">强制内置</option>
          <option value="external">仅用外部命令</option>
        </select>
      </div>
      <div className="flex items-center gap-2">
        <label htmlFor="ocr-idle-select">空闲保留</label>
        <select
          id="ocr-idle-select"
          className={selectClass}
          value={String(idleMs)}
          disabled={disabled}
          onChange={(event) => onIdleChange(Number(event.target.value))}
        >
          <option value="0">用完即停（0s）</option>
          <option value="30000">30 秒</option>
          <option value="120000">120 秒（默认）</option>
          <option value="300000">300 秒</option>
        </select>
      </div>
    </div>
  );
}

function UninstallButton({ disabled, onConfirm }: { disabled: boolean; onConfirm: () => void }) {
  const [confirming, setConfirming] = useState(false);
  if (!confirming) {
    return (
      <Button
        type="button"
        size="sm"
        variant="ghost"
        disabled={disabled}
        onClick={() => setConfirming(true)}
        data-testid="ocr-uninstall-models"
      >
        卸载模型
      </Button>
    );
  }
  return (
    <span className="inline-flex items-center gap-1.5">
      <Button
        type="button"
        size="sm"
        variant="destructive"
        disabled={disabled}
        onClick={() => {
          setConfirming(false);
          onConfirm();
        }}
      >
        确认删除模型文件
      </Button>
      <Button type="button" size="sm" variant="ghost" onClick={() => setConfirming(false)}>
        取消
      </Button>
    </span>
  );
}

interface OcrActionCtx {
  runtimeState: OcrRuntimeInfo['state'];
  onRefresh?: () => Promise<void>;
  setRuntime: (r: OcrRuntimeInfo) => void;
  setInstalling: (v: boolean) => void;
  setBusyAction: (b: BusyAction) => void;
  setError: (msg: string) => void;
}

async function installModelsTask(ctx: OcrActionCtx, localPath?: string): Promise<void> {
  ctx.setInstalling(true);
  try {
    await materialApi.installOcrModels(localPath);
    if (ctx.onRefresh) await ctx.onRefresh();
    toast.success(localPath ? '内置 OCR 模型已从本地导入并通过 SHA-256 校验' : '内置 RapidOCR 中文模型安装完成，图片与扫描 PDF 可直接识别');
  } finally {
    ctx.setInstalling(false);
  }
}

async function applyEngineTask(ctx: OcrActionCtx, next: OcrEngine): Promise<void> {
  await materialApi.configureOcr({ engine: next });
  if (next === 'external') {
    const res = await materialApi.stopOcrProcess();
    ctx.setRuntime(res.runtime);
    toast.success('已切换为仅用外部命令，内置 OCR 子进程内存已立即释放');
  } else {
    toast.success('OCR 引擎模式已更新，下次识别立即生效');
  }
  if (ctx.onRefresh) await ctx.onRefresh();
}

async function applyIdleTask(ctx: OcrActionCtx, nextIdleMs: number): Promise<void> {
  await materialApi.configureOcr({ idleMs: nextIdleMs });
  if (nextIdleMs === 0 && ctx.runtimeState === 'idle') {
    const res = await materialApi.stopOcrProcess();
    ctx.setRuntime(res.runtime);
  }
  toast.success(nextIdleMs === 0 ? '已设为用完即停：队列跑完立即释放全部子进程内存' : `空闲保留时长已设为 ${nextIdleMs / 1000} 秒`);
  if (ctx.onRefresh) await ctx.onRefresh();
}

function useOcrActions(ctx: OcrActionCtx) {
  const runTask = async (kind: BusyAction, work: () => Promise<void>) => {
    ctx.setBusyAction(kind);
    ctx.setError('');
    try {
      await work();
    } catch (err) {
      ctx.setError(err instanceof Error ? err.message : String(err));
    } finally {
      ctx.setBusyAction('');
    }
  };
  return {
    runInstall: (localPath?: string) => runTask('config', () => installModelsTask(ctx, localPath)),
    applyEngine: (next: OcrEngine) => runTask('config', () => applyEngineTask(ctx, next)),
    applyIdle: (nextIdleMs: number) => runTask('config', () => applyIdleTask(ctx, nextIdleMs)),
    stopProcess: () =>
      runTask('stop', async () => {
        const res = await materialApi.stopOcrProcess();
        ctx.setRuntime(res.runtime);
        if (ctx.onRefresh) await ctx.onRefresh();
        toast.success('内置 OCR 子进程已停止，常驻内存已释放');
      }),
    uninstallModels: () =>
      runTask('uninstall', async () => {
        await materialApi.uninstallOcrModels();
        ctx.setRuntime(STOPPED_RUNTIME);
        if (ctx.onRefresh) await ctx.onRefresh();
        toast.success('内置 OCR 模型文件已卸载删除（仅清理 4 个官方模型/字典文件，其它文件未动）');
      }),
  };
}

function useOcrRuntimeSync(propRuntime: OcrRuntimeInfo | null | undefined, running: boolean, onRefresh?: () => Promise<void>) {
  const [runtime, setRuntime] = useState<OcrRuntimeInfo>(propRuntime ?? STOPPED_RUNTIME);
  useEffect(() => {
    if (propRuntime) setRuntime(propRuntime);
  }, [propRuntime]);
  // 性能护栏：仅在子进程存活且页面可见时低频刷新；子进程停止时零后台轮询、零网络请求。
  useEffect(() => {
    if (!running || !onRefresh) return;
    const timer = setInterval(() => {
      if (document.visibilityState === 'visible') void onRefresh();
    }, 5000);
    return () => clearInterval(timer);
  }, [running, onRefresh]);
  return [runtime, setRuntime] as const;
}

export default function OcrBuiltinModels({ state, onRefresh }: { state?: MaterialCapabilities; onRefresh?: () => Promise<void> }) {
  const [installing, setInstalling] = useState(false);
  const [busyAction, setBusyAction] = useState<BusyAction>('');
  const [sourceDir, setSourceDir] = useState('');
  const [error, setError] = useState('');
  const [runtime, setRuntime] = useOcrRuntimeSync(state?.ocr.runtime, Boolean(state?.ocr.runtime?.running || false), onRefresh);
  const installed = Boolean(state?.ocr.builtin?.installed);
  const engine = (state?.ocr.config.engine ?? 'auto') as OcrEngine;
  const idleMs = state?.ocr.config.idleMs ?? 120_000;
  const modelDir = state?.ocr.builtin?.modelDir || state?.ocr.config.modelDir || '本机数据盘 ocr-models 目录';
  const busy = installing || Boolean(busyAction);
  const { runInstall, applyEngine, applyIdle, stopProcess, uninstallModels } = useOcrActions({
    runtimeState: runtime.state,
    onRefresh,
    setRuntime,
    setInstalling,
    setBusyAction,
    setError,
  });

  return (
    <section aria-label="内置 OCR 模型" className="flex flex-col gap-3 rounded-lg border p-4" data-testid="ocr-builtin-models">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 className="text-sm font-semibold">内置 RapidOCR 中文模型（零外部依赖）</h3>
          <p className="text-xs text-muted-foreground">按需启动子进程、空闲自动彻底回收；切为外部引擎或停用插件时立即释放内存。</p>
        </div>
        <span
          className={`rounded-full px-2.5 py-1 text-xs ${installed ? 'bg-emerald-500/15 text-emerald-700' : 'bg-muted text-muted-foreground'}`}
        >
          {installed ? '已就绪' : '未安装'}
        </span>
      </div>
      <OcrRuntimePanel runtime={runtime} busy={busy} onStop={() => void stopProcess()} />
      <OcrRuntimeControls
        engine={engine}
        idleMs={idleMs}
        disabled={busy}
        onEngineChange={(v) => void applyEngine(v)}
        onIdleChange={(v) => void applyIdle(v)}
      />
      <p className="text-xs break-all text-muted-foreground">模型目录：{modelDir}</p>
      <div className="flex flex-wrap items-center gap-2">
        <Button type="button" size="sm" disabled={busy} onClick={() => void runInstall()}>
          {installing ? '正在下载并校验…' : installed ? '校验并补全模型' : '一键下载内置模型（约 16 MB）'}
        </Button>
        <UninstallButton disabled={busy || !installed} onConfirm={() => void uninstallModels()} />
        <span className="text-xs text-muted-foreground">仅在使用内置 OCR 时拉起进程，固定 SHA-256 校验。</span>
      </div>
      <LocalImportForm sourceDir={sourceDir} disabled={busy} onSourceDir={setSourceDir} onSubmit={(p) => void runInstall(p)} />
      {error && (
        <p role="alert" className="settings-inline-error text-xs">
          {error}
        </p>
      )}
    </section>
  );
}
