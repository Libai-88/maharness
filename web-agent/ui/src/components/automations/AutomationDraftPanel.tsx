import type { ReactNode } from 'react';
import { Check, Plus, RefreshCw, X } from 'lucide-react';
import type { Automation } from '../../automation-api';
import { type AutomationDraft, triggerPreview } from '../../automation-form';
import { Button } from '../ui/button';
import { Input } from '../ui/input';
import { Label } from '../ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../ui/select';
import { Textarea } from '../ui/textarea';
import TriggerFields from './TriggerFields';

export interface DraftPanelProps {
  form: AutomationDraft;
  editing: Automation | null;
  saving: boolean;
  missing: string[];
  onChange: (next: AutomationDraft) => void;
  onSave: () => void;
  onCancelEdit: () => void;
}

function SectionTitle({ index, children }: { index: string; children: ReactNode }) {
  return (
    <legend className="mb-2 flex items-center gap-2 p-0 text-xs font-medium text-muted-foreground">
      <span className="font-mono text-[10px] tabular-nums text-muted-foreground">{index}</span>
      {children}
    </legend>
  );
}

function BasicsFields({ form, onChange }: { form: AutomationDraft; onChange: (next: AutomationDraft) => void }) {
  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-col gap-1.5">
        <Label htmlFor="automation-name">名称</Label>
        <Input
          id="automation-name"
          value={form.name}
          onChange={(event) => onChange({ ...form, name: event.target.value })}
          placeholder="每周整理项目进展"
        />
      </div>
      <div className="flex flex-col gap-1.5">
        <Label htmlFor="automation-prompt">要执行的任务</Label>
        <Textarea
          id="automation-prompt"
          rows={5}
          value={form.prompt}
          onChange={(event) => onChange({ ...form, prompt: event.target.value })}
          placeholder="阅读本周新增文件，整理进展、风险和下周计划，并生成一份 DOCX。"
        />
      </div>
    </div>
  );
}

function TriggerSection({ form, onChange }: { form: AutomationDraft; onChange: (next: AutomationDraft) => void }) {
  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-col gap-1.5">
        <Label>触发方式</Label>
        <Select value={form.kind} onValueChange={(value) => onChange({ ...form, kind: value as AutomationDraft['kind'] })}>
          <SelectTrigger aria-label="触发方式">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="manual">手动运行</SelectItem>
            <SelectItem value="once">单次时间</SelectItem>
            <SelectItem value="schedule">周期时间</SelectItem>
            <SelectItem value="file">工作区文件变化</SelectItem>
            <SelectItem value="url">公开网址变化</SelectItem>
          </SelectContent>
        </Select>
      </div>
      <TriggerFields form={form} onChange={onChange} />
    </div>
  );
}

function DeliveryField({ form, onChange }: { form: AutomationDraft; onChange: (next: AutomationDraft) => void }) {
  const known = ['inherit', 'report', 'conditional'].includes(form.deliveryPolicy);
  return (
    <div className="flex flex-col gap-1.5">
      <Label htmlFor="automation-delivery-policy">结果汇报方式</Label>
      <Select value={form.deliveryPolicy} onValueChange={(value) => onChange({ ...form, deliveryPolicy: value })}>
        <SelectTrigger id="automation-delivery-policy" aria-label="结果汇报方式">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value="inherit">默认汇报（每次显示结果）</SelectItem>
          <SelectItem value="report">每次汇报</SelectItem>
          <SelectItem value="conditional">按条件汇报（允许任务提议静默）</SelectItem>
          {!known && <SelectItem value={form.deliveryPolicy}>{`未知策略（${form.deliveryPolicy}）`}</SelectItem>}
        </SelectContent>
      </Select>
      <p className="text-[11px] leading-relaxed text-muted-foreground">
        按条件汇报时，任务只有在运行中提交有效静默提议才会免打扰；失败、中断、待审批、验收失败和未知状态始终会提醒。
      </p>
    </div>
  );
}

const MISFIRE_OPTIONS = [
  { value: '0', label: '不补跑（错过即跳过）' },
  { value: '3600000', label: '1 小时' },
  { value: '21600000', label: '6 小时' },
  { value: '86400000', label: '24 小时（默认）' },
  { value: '259200000', label: '3 天' },
  { value: '604800000', label: '7 天' },
];

function RetryFields({ form, onChange }: { form: AutomationDraft; onChange: (next: AutomationDraft) => void }) {
  return (
    <>
      <div className="flex flex-col gap-1.5">
        <Label htmlFor="automation-retry-max-attempts">失败重试</Label>
        <Select value={form.retryMaxAttempts} onValueChange={(value) => onChange({ ...form, retryMaxAttempts: value })}>
          <SelectTrigger id="automation-retry-max-attempts" aria-label="失败重试次数">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {['1', '2', '3', '4', '5'].map((value) => (
              <SelectItem key={value} value={value}>
                {value === '1' ? '1 次（不自动重试）' : `最多 ${value} 次`}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
      <div className="flex flex-col gap-1.5">
        <Label htmlFor="automation-retry-backoff-sec">首次重试等待（秒）</Label>
        <Input
          id="automation-retry-backoff-sec"
          aria-label="首次重试等待（秒）"
          type="number"
          min={0}
          max={3600}
          step={1}
          value={form.retryBackoffSec}
          onChange={(event) => onChange({ ...form, retryBackoffSec: event.target.value })}
        />
      </div>
      <div className="flex flex-col gap-1.5">
        <Label htmlFor="automation-retry-multiplier">退避倍率</Label>
        <Input
          id="automation-retry-multiplier"
          aria-label="退避倍率"
          type="number"
          min={1}
          max={10}
          step={0.5}
          value={form.retryBackoffMultiplier}
          onChange={(event) => onChange({ ...form, retryBackoffMultiplier: event.target.value })}
        />
      </div>
    </>
  );
}

function MisfireField({ form, onChange }: { form: AutomationDraft; onChange: (next: AutomationDraft) => void }) {
  const known = MISFIRE_OPTIONS.some((option) => option.value === form.misfireGraceMs);
  return (
    <div className="flex flex-col gap-1.5">
      <Label htmlFor="automation-misfire-grace">错过计划的补跑窗口</Label>
      <Select value={form.misfireGraceMs} onValueChange={(value) => onChange({ ...form, misfireGraceMs: value })}>
        <SelectTrigger id="automation-misfire-grace" aria-label="补跑窗口">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {MISFIRE_OPTIONS.map((option) => (
            <SelectItem key={option.value} value={option.value}>
              {option.label}
            </SelectItem>
          ))}
          {!known && <SelectItem value={form.misfireGraceMs}>{`自定义（${form.misfireGraceMs} ms）`}</SelectItem>}
        </SelectContent>
      </Select>
    </div>
  );
}

function ConcurrencyField({ form, onChange }: { form: AutomationDraft; onChange: (next: AutomationDraft) => void }) {
  return (
    <div className="flex flex-col gap-1.5">
      <Label htmlFor="automation-overlap-policy">并发运行策略</Label>
      <Select
        value={form.overlapPolicy === 'queue' ? 'queue' : 'skip'}
        onValueChange={(value) => onChange({ ...form, overlapPolicy: value as AutomationDraft['overlapPolicy'] })}
      >
        <SelectTrigger id="automation-overlap-policy" aria-label="并发运行策略">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value="skip">跳过本次（默认）</SelectItem>
          <SelectItem value="queue">排队一次，当前运行结束后自动开始</SelectItem>
        </SelectContent>
      </Select>
      <p className="text-[11px] leading-relaxed text-muted-foreground">
        上一次运行尚未结束时：跳过会记录一次已跳过并保留原因；排队最多保留 1
        条，队列中已有待运行项时本次跳过。暂停或取消自动化会清空排队项。
      </p>
    </div>
  );
}

function ResilienceFields({ form, onChange }: { form: AutomationDraft; onChange: (next: AutomationDraft) => void }) {
  return (
    <div className="flex flex-col gap-3">
      <ConcurrencyField form={form} onChange={onChange} />
      <div className="grid gap-3 sm:grid-cols-3">
        <RetryFields form={form} onChange={onChange} />
      </div>
      <MisfireField form={form} onChange={onChange} />
      <p className="text-[11px] leading-relaxed text-muted-foreground">
        运行失败后按等待时间与倍率自动重试（含首次最多 5
        次）；错过计划时间在窗口内仍会补跑，超出则跳过并记录原因。修改重试或补跑策略会要求重新确认。
      </p>
    </div>
  );
}

function DraftPreview({ form }: { form: AutomationDraft }) {
  const preview = triggerPreview(form);
  return (
    <div
      data-testid="automation-draft-preview"
      className={`rounded-xl border px-3.5 py-3 text-xs leading-relaxed ${
        preview.ready ? 'border-border/70 bg-muted/40 text-foreground/80' : 'border-dashed border-border text-muted-foreground'
      }`}
    >
      <p className="text-[10px] font-medium tracking-[0.16em] text-muted-foreground">值守单预览</p>
      <p className="mt-1">{preview.text}</p>
    </div>
  );
}

function DraftFooter({
  editing,
  saving,
  missing,
  onCancelEdit,
}: {
  editing: Automation | null;
  saving: boolean;
  missing: string[];
  onCancelEdit: () => void;
}) {
  return (
    <div className="border-t border-border/60 pt-4">
      <div className="flex flex-wrap items-center gap-2">
        <Button type="submit" disabled={saving || missing.length > 0}>
          {saving ? <RefreshCw className="animate-spin" /> : editing ? <Check /> : <Plus />}
          {editing ? '保存修改' : '创建自动化'}
        </Button>
        {editing && (
          <Button type="button" variant="ghost" onClick={onCancelEdit} disabled={saving}>
            <X data-icon="inline-start" />
            取消修改
          </Button>
        )}
      </div>
      {missing.length > 0 && <p className="mt-2 text-xs text-muted-foreground">还差：{missing.join('、')}</p>}
    </div>
  );
}

export default function AutomationDraftPanel({ form, editing, saving, missing, onChange, onSave, onCancelEdit }: DraftPanelProps) {
  return (
    <section
      id="automation-draft"
      data-testid="automation-draft"
      aria-labelledby="automation-draft-title"
      className="min-w-0 self-start rounded-2xl border border-border/70 bg-card p-5 shadow-[var(--shadow-2xs)] sm:p-6 xl:sticky xl:top-6"
    >
      <div className="flex items-start justify-between gap-3">
        <div>
          <p className="text-[10px] font-medium tracking-[0.18em] text-muted-foreground">起草台</p>
          <h2 id="automation-draft-title" data-testid="automation-draft-title" className="mt-1 text-lg font-semibold tracking-[-0.02em]">
            {editing ? '修改自动化' : '新建自动化'}
          </h2>
        </div>
        {editing && (
          <span className="rounded-full bg-state-attention px-2 py-0.5 text-[11px] font-medium text-foreground/85">正在修改</span>
        )}
      </div>
      <p className="mt-2 text-xs leading-relaxed text-muted-foreground">用自然语言说明任务，再选一个简单触发方式。无需编写 cron 或脚本。</p>
      <form
        className="mt-4 flex flex-col gap-4"
        onSubmit={(event) => {
          event.preventDefault();
          onSave();
        }}
      >
        <fieldset className="min-w-0 border-0 p-0">
          <SectionTitle index="01">做什么</SectionTitle>
          <BasicsFields form={form} onChange={onChange} />
        </fieldset>
        <fieldset className="min-w-0 border-0 p-0">
          <SectionTitle index="02">何时开工</SectionTitle>
          <TriggerSection form={form} onChange={onChange} />
        </fieldset>
        <DraftPreview form={form} />
        <fieldset className="min-w-0 border-0 p-0">
          <SectionTitle index="03">边界与汇报</SectionTitle>
          <div className="flex flex-col gap-3">
            <DeliveryField form={form} onChange={onChange} />
            <p className="text-xs leading-relaxed text-muted-foreground">
              周期、文件和网址监控会在任务真正启用前要求确认。每次运行沿用当前模型、任务权限与审批边界。
            </p>
          </div>
        </fieldset>
        <fieldset className="min-w-0 border-0 p-0">
          <SectionTitle index="04">失败与补跑</SectionTitle>
          <ResilienceFields form={form} onChange={onChange} />
        </fieldset>
        <DraftFooter editing={editing} saving={saving} missing={missing} onCancelEdit={onCancelEdit} />
      </form>
    </section>
  );
}
