import { useEffect, useState } from 'react';
import { Loader2, Save } from 'lucide-react';
import type { MemoryGovernanceOverviewWire, MemoryGovernancePolicyWire } from '@/generated/contracts';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';

interface PolicyDraft {
  autoExtract: boolean;
  autoPromote: boolean;
  promoteThreshold: string;
  dedupeThreshold: string;
  conflictThreshold: string;
  staleDays: string;
  lowConfidence: string;
  candidateTtlDays: string;
}

interface Props {
  overview: MemoryGovernanceOverviewWire;
  busy: boolean;
  onSave: (patch: Partial<MemoryGovernancePolicyWire>) => Promise<boolean>;
}

const EMBEDDING_STATUS_LABEL: Record<MemoryGovernanceOverviewWire['embedding']['status'], string> = {
  disabled: '未启用',
  unconfigured: '待配置',
  ok: '正常',
  near_limit: '接近预算',
  exceeded: '超预算',
};

function draftOf(policy: MemoryGovernancePolicyWire): PolicyDraft {
  return {
    autoExtract: policy.autoExtract,
    autoPromote: policy.autoPromote,
    promoteThreshold: String(policy.promoteThreshold),
    dedupeThreshold: String(policy.dedupeThreshold),
    conflictThreshold: String(policy.conflictThreshold),
    staleDays: String(policy.staleDays),
    lowConfidence: String(policy.lowConfidence),
    candidateTtlDays: String(policy.candidateTtlDays),
  };
}

function parseUnit(raw: string, label: string): number | string {
  const value = Number(raw);
  if (raw.trim() === '' || !Number.isFinite(value) || value < 0 || value > 1) return `${label}需在 0 到 1 之间`;
  return value;
}

function parseDays(raw: string, label: string, max: number): number | string {
  const value = Number(raw);
  if (raw.trim() === '' || !Number.isInteger(value) || value < 1 || value > max) return `${label}需为 1 到 ${max} 的整数`;
  return value;
}

function patchOfDraft(draft: PolicyDraft): Partial<MemoryGovernancePolicyWire> | string {
  const promoteThreshold = parseUnit(draft.promoteThreshold, '自动晋升阈值');
  if (typeof promoteThreshold === 'string') return promoteThreshold;
  const dedupeThreshold = parseUnit(draft.dedupeThreshold, '查重阈值');
  if (typeof dedupeThreshold === 'string') return dedupeThreshold;
  const conflictThreshold = parseUnit(draft.conflictThreshold, '冲突阈值');
  if (typeof conflictThreshold === 'string') return conflictThreshold;
  const lowConfidence = parseUnit(draft.lowConfidence, '低置信阈值');
  if (typeof lowConfidence === 'string') return lowConfidence;
  const staleDays = parseDays(draft.staleDays, '陈旧天数', 3650);
  if (typeof staleDays === 'string') return staleDays;
  const candidateTtlDays = parseDays(draft.candidateTtlDays, '候选保留天数', 365);
  if (typeof candidateTtlDays === 'string') return candidateTtlDays;
  return {
    autoExtract: draft.autoExtract,
    autoPromote: draft.autoPromote,
    promoteThreshold,
    dedupeThreshold,
    conflictThreshold,
    staleDays,
    lowConfidence,
    candidateTtlDays,
  };
}

function UnitField(props: { id: string; label: string; value: string; disabled: boolean; onChange: (value: string) => void }) {
  return (
    <div className="flex flex-col gap-1.5">
      <Label htmlFor={props.id}>{props.label}</Label>
      <Input
        id={props.id}
        type="number"
        min={0}
        max={1}
        step={0.01}
        value={props.value}
        disabled={props.disabled}
        onChange={(event) => props.onChange(event.target.value)}
      />
    </div>
  );
}

function DayField(props: { id: string; label: string; max: number; value: string; disabled: boolean; onChange: (value: string) => void }) {
  return (
    <div className="flex flex-col gap-1.5">
      <Label htmlFor={props.id}>{props.label}</Label>
      <Input
        id={props.id}
        type="number"
        min={1}
        max={props.max}
        step={1}
        value={props.value}
        disabled={props.disabled}
        onChange={(event) => props.onChange(event.target.value)}
      />
    </div>
  );
}

function SwitchRow(props: {
  id: string;
  label: string;
  description: string;
  checked: boolean;
  disabled: boolean;
  onToggle: (checked: boolean) => void;
}) {
  return (
    <div className="flex items-start justify-between gap-3 rounded-xl border border-border/70 bg-muted/20 px-4 py-3">
      <div className="flex flex-col gap-0.5">
        <Label htmlFor={props.id}>{props.label}</Label>
        <p className="text-xs leading-relaxed text-muted-foreground">{props.description}</p>
      </div>
      <Switch id={props.id} checked={props.checked} disabled={props.disabled} onCheckedChange={props.onToggle} />
    </div>
  );
}

function PolicyFields({ draft, disabled, patch }: { draft: PolicyDraft; disabled: boolean; patch: (value: Partial<PolicyDraft>) => void }) {
  const unit = (
    field: keyof Pick<PolicyDraft, 'promoteThreshold' | 'dedupeThreshold' | 'conflictThreshold' | 'lowConfidence'>,
    label: string,
  ) => (
    <UnitField
      id={`memory-policy-${field}`}
      label={label}
      value={draft[field]}
      disabled={disabled}
      onChange={(value) => patch({ [field]: value })}
    />
  );
  return (
    <>
      <div className="grid gap-3 md:grid-cols-2">
        <SwitchRow
          id="memory-policy-auto-extract"
          label="自动抽取"
          description="每轮用户消息结束后，规则抽取偏好与指令进入候选队列；关闭后仅允许手动抽取。"
          checked={draft.autoExtract}
          disabled={disabled}
          onToggle={(checked) => patch({ autoExtract: checked })}
        />
        <SwitchRow
          id="memory-policy-auto-promote"
          label="自动晋升"
          description="候选分数达到自动晋升阈值且无语义冲突时直接写入长期记忆；有冲突的候选仍保留待审。"
          checked={draft.autoPromote}
          disabled={disabled}
          onToggle={(checked) => patch({ autoPromote: checked })}
        />
      </div>
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        {unit('promoteThreshold', '自动晋升阈值（0–1）')}
        {unit('dedupeThreshold', '查重阈值（0–1）')}
        {unit('conflictThreshold', '冲突阈值（0–1）')}
        {unit('lowConfidence', '低置信阈值（0–1）')}
        <DayField
          id="memory-policy-stale-days"
          label="陈旧天数（1–3650）"
          max={3650}
          value={draft.staleDays}
          disabled={disabled}
          onChange={(value) => patch({ staleDays: value })}
        />
        <DayField
          id="memory-policy-candidate-ttl"
          label="候选保留天数（1–365）"
          max={365}
          value={draft.candidateTtlDays}
          disabled={disabled}
          onChange={(value) => patch({ candidateTtlDays: value })}
        />
      </div>
    </>
  );
}

function PolicySummary({ overview }: { overview: MemoryGovernanceOverviewWire }) {
  const { totals, embedding } = overview;
  const cells = [
    { value: String(totals.pendingCandidates), label: '条 · 待审候选' },
    { value: String(totals.pendingForget), label: '项 · 待确认遗忘' },
    { value: String(totals.conflicts), label: '条 · 候选语义冲突' },
    { value: EMBEDDING_STATUS_LABEL[embedding.status], label: '本地 Embedding 状态' },
  ];
  return (
    <div className="settings-capacity-strip" data-testid="memory-governance-summary">
      {cells.map((cell) => (
        <span key={cell.label} className="settings-capacity-cell">
          <b>{cell.value}</b>
          <small>{cell.label}</small>
        </span>
      ))}
    </div>
  );
}

function PolicyForm(props: {
  draft: PolicyDraft;
  busy: boolean;
  problem: string | null;
  patch: (value: Partial<PolicyDraft>) => void;
  onSubmit: () => void;
}) {
  return (
    <form
      className="flex flex-col gap-3"
      data-testid="memory-policy-form"
      onSubmit={(event) => {
        event.preventDefault();
        props.onSubmit();
      }}
    >
      <PolicyFields draft={props.draft} disabled={props.busy} patch={props.patch} />
      {props.problem && (
        <p className="text-sm text-destructive" role="alert">
          {props.problem}
        </p>
      )}
      <div className="flex justify-end">
        <Button type="submit" size="sm" disabled={props.busy}>
          {props.busy ? <Loader2 className="animate-spin" /> : <Save />}
          保存治理策略
        </Button>
      </div>
    </form>
  );
}

/** 记忆治理策略：自动抽取/晋升开关、阈值与遗忘扫描默认参数，并总览待审候选、遗忘与冲突计数。 */
export default function MemoryPolicyCard({ overview, busy, onSave }: Props) {
  const [draft, setDraft] = useState<PolicyDraft>(() => draftOf(overview.policy));
  const [problem, setProblem] = useState<string | null>(null);
  const serverKey = JSON.stringify(overview.policy);

  useEffect(() => {
    setDraft(draftOf(JSON.parse(serverKey) as MemoryGovernancePolicyWire));
    setProblem(null);
  }, [serverKey]);

  const submit = async () => {
    const patch = patchOfDraft(draft);
    if (typeof patch === 'string') return setProblem(patch);
    setProblem(null);
    await onSave(patch);
  };

  return (
    <Card data-testid="memory-governance-card">
      <CardHeader>
        <CardTitle>记忆治理与自动抽取</CardTitle>
        <CardDescription>
          用户消息中的显式指令与偏好先进入候选队列，经查重和语义冲突检测后再晋升为长期记忆；遗忘队列只给建议，不会静默删除。
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        <PolicySummary overview={overview} />
        <PolicyForm
          draft={draft}
          busy={busy}
          problem={problem}
          patch={(value) => setDraft((current) => ({ ...current, ...value }))}
          onSubmit={() => void submit()}
        />
      </CardContent>
    </Card>
  );
}
