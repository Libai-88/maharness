import { useEffect, useState } from 'react';
import { RefreshCw, Upload } from 'lucide-react';
import { toast } from 'sonner';
import type {
  MemoryImportActionWire,
  MemoryImportItemWire,
  MemoryImportPlanWire,
  MemoryImportResponseWire,
  MemoryImportStrategyWire,
} from '@/generated/contracts';
import { memoryApi } from '@/memory-api';
import { Notice } from '@/components/settings-common';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Textarea } from '@/components/ui/textarea';
import { memoryErrorMessage } from './useMemoryAdmin';

const MAX_FILE_BYTES = 5 * 1024 * 1024;
const MAX_RENDERED_ITEMS = 50;

const ACTION_LABELS: Record<MemoryImportActionWire, string> = {
  add: '新增',
  skip: '跳过',
  replace: '替换',
  merge_into_existing: '合并到已有',
  add_as_copy: '作为副本新增',
};

const KIND_LABELS: Record<string, string> = {
  new: '全新',
  identical: '完全一致',
  duplicate_text: '内容重复',
  id_conflict: 'ID 冲突',
  new_conflict: '新冲突',
  block_new: '新增核心块',
  block_identical: '核心块一致',
  block_conflict: '核心块冲突',
};

function itemTitle(item: MemoryImportItemWire): string {
  const incoming = item.incoming as { text?: string; name?: string };
  return incoming.text ?? incoming.name ?? item.key;
}

function PlanSummary({ plan }: { plan: MemoryImportPlanWire }) {
  const cells = [
    { label: '新增', value: plan.counts.add },
    { label: '替换', value: plan.counts.replace },
    { label: '合并', value: plan.counts.merge },
    { label: '副本', value: plan.counts.copy },
    { label: '跳过', value: plan.counts.skip },
    { label: '冲突', value: plan.counts.conflicts },
  ];
  return (
    <div className="flex flex-col gap-2 rounded-xl border border-border/70 bg-muted/25 p-3">
      <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs">
        {cells.map((cell) => (
          <span key={cell.label} className="tabular-nums">
            <span className="text-muted-foreground">{cell.label} </span>
            <b>{cell.value}</b>
          </span>
        ))}
        <span className="text-muted-foreground">
          共 {plan.counts.factsTotal} 条记忆 · {plan.counts.blocksTotal} 个核心块
        </span>
      </div>
      <p className="text-[11px] text-muted-foreground tabular-nums">
        导入后记忆 {plan.quota.factsBefore} → {plan.quota.factsAfter} / {plan.quota.factLimit}，核心块 {plan.quota.blocksBefore} →{' '}
        {plan.quota.blocksAfter} / {plan.quota.blockLimit}
      </p>
      {plan.quota.exceeded && <Notice ok={false}>导入后将超出记忆或核心块配额，请先清理或减少导入内容；当前方案无法确认导入。</Notice>}
      {plan.warnings.length > 0 && (
        <ul className="list-disc pl-4 text-[11px] leading-relaxed text-muted-foreground">
          {plan.warnings.map((warning) => (
            <li key={warning}>{warning}</li>
          ))}
        </ul>
      )}
    </div>
  );
}

function PlanItems({ plan }: { plan: MemoryImportPlanWire }) {
  const shown = plan.items.slice(0, MAX_RENDERED_ITEMS);
  return (
    <div data-testid="memory-import-plan" className="flex max-h-64 flex-col gap-2 overflow-y-auto pr-1">
      <ul className="flex flex-col gap-1.5">
        {shown.map((item) => (
          <li
            key={`${item.type}:${item.key}`}
            className="flex flex-wrap items-center gap-x-2 gap-y-1 rounded-lg border border-border/60 px-2.5 py-2 text-xs"
          >
            <span className="rounded bg-muted px-1.5 py-0.5 text-[10px] text-muted-foreground">
              {item.type === 'fact' ? '记忆' : '核心块'}
            </span>
            <span className="font-medium">{ACTION_LABELS[item.action]}</span>
            <span className="text-muted-foreground">{KIND_LABELS[item.kind] ?? item.kind}</span>
            <span className="min-w-0 flex-1 truncate" title={itemTitle(item)}>
              {itemTitle(item)}
            </span>
            {item.reason && <span className="text-[11px] text-muted-foreground">{item.reason}</span>}
          </li>
        ))}
      </ul>
      {plan.items.length > shown.length && (
        <p className="text-[11px] text-muted-foreground">
          仅展示前 {shown.length} 项，共 {plan.items.length} 项。
        </p>
      )}
    </div>
  );
}

function StrategyField({
  strategy,
  busy,
  onChange,
}: {
  strategy: MemoryImportStrategyWire;
  busy: boolean;
  onChange: (value: MemoryImportStrategyWire) => void;
}) {
  return (
    <div className="flex flex-col gap-1.5">
      <Label htmlFor="memory-import-strategy">导入策略</Label>
      <Select value={strategy} onValueChange={(value) => onChange(value as MemoryImportStrategyWire)} disabled={busy}>
        <SelectTrigger id="memory-import-strategy" aria-label="导入策略">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value="merge">合并（默认）：保留已有，冲突项合并或跳过</SelectItem>
          <SelectItem value="overwrite">覆盖：同 ID 或同内容项替换已有</SelectItem>
          <SelectItem value="skip">跳过：只导入全新项</SelectItem>
        </SelectContent>
      </Select>
      <p className="text-[11px] leading-relaxed text-muted-foreground">
        支持 maharness 原生 JSON（含 SHA-256 校验）与 Mem0 外部导出格式；Markdown 导出用于阅读归档。先预览再确认，确认前不会写入任何记忆。
      </p>
    </div>
  );
}

function useMemoryImportState(open: boolean) {
  const [content, setContent] = useState('');
  const [strategy, setStrategy] = useState<MemoryImportStrategyWire>('merge');
  const [plan, setPlan] = useState<MemoryImportPlanWire | null>(null);
  const [busy, setBusy] = useState<'preview' | 'import' | null>(null);
  const [error, setError] = useState('');
  useEffect(() => {
    if (!open) return;
    setContent('');
    setStrategy('merge');
    setPlan(null);
    setBusy(null);
    setError('');
  }, [open]);
  return { content, setContent, strategy, setStrategy, plan, setPlan, busy, setBusy, error, setError };
}

type ImportState = ReturnType<typeof useMemoryImportState>;

function useImportContent(state: ImportState) {
  const updateContent = (next: string) => {
    state.setContent(next);
    state.setPlan(null);
    state.setError('');
  };
  const readFile = async (file: File | undefined) => {
    if (!file) return;
    if (file.size > MAX_FILE_BYTES) {
      state.setError('导入文件不能超过 5 MB，请确认选择的是记忆导出 JSON 文件');
      return;
    }
    try {
      updateContent(await file.text());
    } catch {
      state.setError('读取文件失败，请重试或直接粘贴 JSON 内容');
    }
  };
  const changeStrategy = (value: MemoryImportStrategyWire) => {
    state.setStrategy(value);
    state.setPlan(null);
    state.setError('');
  };
  return { updateContent, readFile, changeStrategy };
}

function useImportSubmit(state: ImportState, onApplied: (result: MemoryImportResponseWire) => Promise<void>, onClose: () => void) {
  const preview = async () => {
    state.setBusy('preview');
    state.setError('');
    try {
      state.setPlan(await memoryApi.previewImport(state.content.trim(), { strategy: state.strategy }));
    } catch (reason) {
      state.setPlan(null);
      state.setError(memoryErrorMessage(reason));
    } finally {
      state.setBusy(null);
    }
  };
  const apply = async () => {
    if (!state.plan) return;
    state.setBusy('import');
    state.setError('');
    try {
      const result = await memoryApi.importMemory(state.content.trim(), { strategy: state.strategy });
      await onApplied(result);
      toast.success(
        `导入完成：新增 ${result.summary.added}、替换 ${result.summary.replaced}、合并 ${result.summary.merged}、跳过 ${result.summary.skipped}`,
      );
      onClose();
    } catch (reason) {
      state.setError(memoryErrorMessage(reason));
    } finally {
      state.setBusy(null);
    }
  };
  return { preview, apply };
}

function MemoryImportInputs({
  state,
  updateContent,
  readFile,
  changeStrategy,
}: {
  state: ImportState;
  updateContent: (next: string) => void;
  readFile: (file: File | undefined) => Promise<void>;
  changeStrategy: (value: MemoryImportStrategyWire) => void;
}) {
  const busy = state.busy !== null;
  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-col gap-1.5">
        <Label htmlFor="memory-import-file">选择导出文件（.json）</Label>
        <Input
          id="memory-import-file"
          aria-label="选择记忆导出文件"
          type="file"
          accept=".json,application/json,.md,.markdown,text/markdown"
          disabled={busy}
          onChange={(event) => {
            void readFile(event.target.files?.[0]);
            event.target.value = '';
          }}
        />
      </div>
      <div className="flex flex-col gap-1.5">
        <Label htmlFor="memory-import-content">导入内容</Label>
        <Textarea
          id="memory-import-content"
          aria-label="导入内容"
          rows={7}
          value={state.content}
          onChange={(event) => updateContent(event.target.value)}
          placeholder="粘贴 JSON 导出内容，或将其保存为 .json 文件后在上方选择"
        />
      </div>
      <StrategyField strategy={state.strategy} busy={busy} onChange={changeStrategy} />
    </div>
  );
}

function MemoryImportFooter({
  state,
  onClose,
  onPreview,
  onApply,
}: {
  state: ImportState;
  onClose: () => void;
  onPreview: () => Promise<void>;
  onApply: () => Promise<void>;
}) {
  const busy = state.busy !== null;
  const blocked = !state.plan || state.plan.quota.exceeded;
  return (
    <DialogFooter>
      <Button type="button" variant="ghost" disabled={busy} onClick={onClose}>
        取消
      </Button>
      <Button type="button" variant="outline" disabled={busy || !state.content.trim()} onClick={() => void onPreview()}>
        {state.busy === 'preview' ? <RefreshCw className="animate-spin" /> : null}
        {state.plan ? '重新预览' : '预览导入'}
      </Button>
      <Button type="button" disabled={busy || blocked || !state.content.trim()} onClick={() => void onApply()}>
        {state.busy === 'import' ? <RefreshCw className="animate-spin" /> : <Upload data-icon="inline-start" />}
        确认导入
      </Button>
    </DialogFooter>
  );
}

interface Props {
  open: boolean;
  onClose: () => void;
  onApplied: (result: MemoryImportResponseWire) => Promise<void>;
}

export default function MemoryImportDialog({ open, onClose, onApplied }: Props) {
  const state = useMemoryImportState(open);
  const input = useImportContent(state);
  const submit = useImportSubmit(state, onApplied, onClose);
  const close = () => {
    if (!state.busy) onClose();
  };
  return (
    <Dialog open={open} onOpenChange={(next) => !next && close()}>
      <DialogContent className="max-h-[88vh] overflow-y-auto sm:max-w-2xl" data-testid="memory-import-dialog">
        <DialogHeader>
          <DialogTitle>导入长期记忆</DialogTitle>
          <DialogDescription>
            从 JSON 文件或粘贴内容导入记忆与核心记忆块；原生导出包会校验 SHA-256 完整性。先预览冲突与配额，再确认写入。
          </DialogDescription>
        </DialogHeader>
        <div className="flex flex-col gap-3">
          <MemoryImportInputs
            state={state}
            updateContent={input.updateContent}
            readFile={input.readFile}
            changeStrategy={input.changeStrategy}
          />
          {state.error && <Notice ok={false}>{state.error}</Notice>}
          {state.plan && <PlanSummary plan={state.plan} />}
          {state.plan && <PlanItems plan={state.plan} />}
        </div>
        <MemoryImportFooter state={state} onClose={close} onPreview={submit.preview} onApply={submit.apply} />
      </DialogContent>
    </Dialog>
  );
}
