import { useEffect, useRef, useState } from 'react';
import { RefreshCw, Upload } from 'lucide-react';
import { toast } from 'sonner';
import { automationApi } from '../../automation-api';
import type {
  AutomationImportAction,
  AutomationImportPlan,
  AutomationImportResult,
  AutomationImportStrategy,
} from '../../automation-import-types';
import { Notice } from '../settings-common';
import { Button } from '../ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '../ui/dialog';
import { Input } from '../ui/input';
import { Label } from '../ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../ui/select';
import { Textarea } from '../ui/textarea';
import { AutomationPlanItems, AutomationPlanSummary } from './AutomationImportPlanView';

const MAX_FILE_BYTES = 5 * 1024 * 1024;
const STRATEGIES: { value: AutomationImportStrategy; label: string }[] = [
  { value: 'skip', label: '跳过已有项（默认）' },
  { value: 'overwrite', label: '覆盖已有项' },
  { value: 'copy', label: '复制已有项为新自动化' },
];
function errorMessage(reason: unknown): string {
  return reason instanceof Error && reason.message ? reason.message : '操作失败，请稍后重试';
}

function parseBundle(content: string): { ok: true; value: unknown } | { ok: false; error: string } {
  if (!content.trim()) return { ok: false, error: '请先粘贴导出包内容或选择 JSON 文件' };
  try {
    const value = JSON.parse(content) as unknown;
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
      return { ok: false, error: '导入内容必须是自动化导出的 JSON 对象' };
    }
    return { ok: true, value };
  } catch {
    return { ok: false, error: '导入内容不是有效的 JSON，请检查文件或粘贴内容是否完整' };
  }
}

function useImportState(open: boolean) {
  const [content, setContent] = useState('');
  const [strategy, setStrategy] = useState<AutomationImportStrategy>('skip');
  const [resolutions, setResolutions] = useState<Record<string, AutomationImportAction>>({});
  const [plan, setPlan] = useState<AutomationImportPlan | null>(null);
  const [busy, setBusy] = useState<'preview' | 'import' | null>(null);
  const [error, setError] = useState('');
  const seq = useRef(0);
  useEffect(() => {
    if (!open) return;
    seq.current += 1;
    setContent('');
    setStrategy('skip');
    setResolutions({});
    setPlan(null);
    setBusy(null);
    setError('');
  }, [open]);
  return { content, setContent, strategy, setStrategy, resolutions, setResolutions, plan, setPlan, busy, setBusy, error, setError, seq };
}

type ImportState = ReturnType<typeof useImportState>;

function useImportSource(state: ImportState) {
  const updateContent = (next: string) => {
    state.seq.current += 1;
    state.setContent(next);
    state.setPlan(null);
    state.setResolutions({});
    state.setError('');
  };
  const readFile = async (file: File | undefined) => {
    if (!file) return;
    if (file.size > MAX_FILE_BYTES) {
      state.setError('导入文件不能超过 5 MB，请确认选择的是自动化导出 JSON 文件');
      return;
    }
    try {
      updateContent(await file.text());
    } catch {
      state.setError('读取文件失败，请重试或直接粘贴 JSON 内容');
    }
  };
  const changeStrategy = (next: AutomationImportStrategy) => {
    state.setStrategy(next);
    state.setResolutions({});
    state.setPlan(null);
    state.setError('');
  };
  return { updateContent, readFile, changeStrategy };
}

function useImportPreview(state: ImportState) {
  const runPreview = async (nextResolutions: Record<string, AutomationImportAction>, nextStrategy: AutomationImportStrategy) => {
    const parsed = parseBundle(state.content);
    if (!parsed.ok) {
      state.setPlan(null);
      state.setError(parsed.error);
      return;
    }
    const current = ++state.seq.current;
    state.setBusy('preview');
    state.setError('');
    try {
      const result = await automationApi.previewAutomationImport({
        bundle: parsed.value,
        strategy: nextStrategy,
        ...(Object.keys(nextResolutions).length > 0 ? { resolutions: nextResolutions } : {}),
      });
      if (current === state.seq.current) state.setPlan(result);
    } catch (reason) {
      if (current === state.seq.current) {
        state.setPlan(null);
        state.setError(errorMessage(reason));
      }
    } finally {
      if (current === state.seq.current) state.setBusy(null);
    }
  };
  const decide = (sourceId: string, action: AutomationImportAction) => {
    const next = { ...state.resolutions, [sourceId]: action };
    state.setResolutions(next);
    void runPreview(next, state.strategy);
  };
  return { runPreview, decide };
}

function useImportApply(state: ImportState, onClose: () => void, onImported: (result: AutomationImportResult) => Promise<void>) {
  return async () => {
    if (!state.plan) return;
    const parsed = parseBundle(state.content);
    if (!parsed.ok) {
      state.setError(parsed.error);
      return;
    }
    state.setBusy('import');
    state.setError('');
    try {
      const result = await automationApi.importAutomations({
        bundle: parsed.value,
        strategy: state.strategy,
        ...(Object.keys(state.resolutions).length > 0 ? { resolutions: state.resolutions } : {}),
      });
      await onImported(result);
      toast.success(
        `导入完成：新增 ${result.summary.added}、替换 ${result.summary.replaced}、复制 ${result.summary.copied}、跳过 ${result.summary.skipped}；导入项均为待确认草稿`,
      );
      onClose();
    } catch (reason) {
      state.setError(errorMessage(reason));
    } finally {
      state.setBusy(null);
    }
  };
}

function ImportSourceFields({
  state,
  updateContent,
  readFile,
}: {
  state: ImportState;
  updateContent: (next: string) => void;
  readFile: (file: File | undefined) => Promise<void>;
}) {
  return (
    <>
      <div className="flex flex-col gap-1.5">
        <Label htmlFor="automation-import-file">选择导出文件（.json）</Label>
        <Input
          id="automation-import-file"
          aria-label="选择自动化导出文件"
          type="file"
          accept=".json,application/json"
          disabled={state.busy !== null}
          onChange={(event) => {
            void readFile(event.target.files?.[0]);
            event.target.value = '';
          }}
        />
      </div>
      <div className="flex flex-col gap-1.5">
        <Label htmlFor="automation-import-content">导入内容</Label>
        <Textarea
          id="automation-import-content"
          aria-label="导入内容"
          rows={7}
          value={state.content}
          onChange={(event) => updateContent(event.target.value)}
          placeholder="粘贴 maharness 自动化导出 JSON 内容"
        />
      </div>
    </>
  );
}

function ImportStrategyField({
  strategy,
  busy,
  onChange,
}: {
  strategy: AutomationImportStrategy;
  busy: boolean;
  onChange: (value: AutomationImportStrategy) => void;
}) {
  return (
    <div className="flex flex-col gap-1.5">
      <Label htmlFor="automation-import-strategy">导入策略</Label>
      <Select value={strategy} disabled={busy} onValueChange={(value) => onChange(value as AutomationImportStrategy)}>
        <SelectTrigger id="automation-import-strategy" aria-label="导入策略">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {STRATEGIES.map((option) => (
            <SelectItem key={option.value} value={option.value}>
              {option.label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      <p className="text-[11px] leading-relaxed text-muted-foreground">
        默认遇到同 ID 冲突时跳过；覆盖会把已有自动化替换为待确认草稿；复制会保留已有项并新建副本。预览后可按项单独修改决策。
      </p>
    </div>
  );
}

function ImportFooter({
  state,
  onClose,
  onPreview,
  onApply,
}: {
  state: ImportState;
  onClose: () => void;
  onPreview: () => void;
  onApply: () => void;
}) {
  const busy = state.busy !== null;
  return (
    <DialogFooter>
      <Button type="button" variant="ghost" disabled={busy} onClick={onClose}>
        取消
      </Button>
      <Button type="button" variant="outline" disabled={busy || !state.content.trim()} onClick={onPreview}>
        {state.busy === 'preview' ? <RefreshCw className="animate-spin" /> : null}
        {state.plan ? '重新预览' : '预览导入'}
      </Button>
      <Button type="button" disabled={busy || !state.plan || !state.content.trim()} onClick={onApply}>
        {state.busy === 'import' ? <RefreshCw className="animate-spin" /> : <Upload data-icon="inline-start" />}
        确认导入
      </Button>
    </DialogFooter>
  );
}

interface Props {
  open: boolean;
  onClose: () => void;
  onImported: (result: AutomationImportResult) => Promise<void>;
}

export default function AutomationImportDialog({ open, onClose, onImported }: Props) {
  const state = useImportState(open);
  const source = useImportSource(state);
  const preview = useImportPreview(state);
  const apply = useImportApply(state, onClose, onImported);
  const close = () => {
    if (!state.busy) onClose();
  };
  return (
    <Dialog open={open} onOpenChange={(next) => !next && close()}>
      <DialogContent className="max-h-[88vh] overflow-y-auto sm:max-w-2xl" data-testid="automation-import-dialog">
        <DialogHeader>
          <DialogTitle>导入自动化</DialogTitle>
          <DialogDescription>
            从导出的 JSON 包导入自动化配置，支持校验导出包完整性、冲突策略与逐项去留；确认前不会写入任何自动化。
          </DialogDescription>
        </DialogHeader>
        <div className="flex flex-col gap-3">
          <ImportSourceFields state={state} updateContent={source.updateContent} readFile={source.readFile} />
          <ImportStrategyField strategy={state.strategy} busy={state.busy !== null} onChange={source.changeStrategy} />
          {state.error && <Notice ok={false}>{state.error}</Notice>}
          {state.plan && <AutomationPlanSummary plan={state.plan} />}
          {state.plan && (
            <AutomationPlanItems plan={state.plan} resolutions={state.resolutions} busy={state.busy !== null} onDecide={preview.decide} />
          )}
        </div>
        <ImportFooter
          state={state}
          onClose={close}
          onPreview={() => void preview.runPreview(state.resolutions, state.strategy)}
          onApply={() => void apply()}
        />
      </DialogContent>
    </Dialog>
  );
}
