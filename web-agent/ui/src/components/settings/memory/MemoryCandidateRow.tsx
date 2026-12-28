import { useState } from 'react';
import { Check, X } from 'lucide-react';
import type { MemoryCandidateWire, MemoryFactWire } from '@/generated/contracts';
import { factConfidencePercent, formatMemoryTime, memorySourceLabel } from '@/memory-format';
import {
  CANDIDATE_KIND_LABELS,
  CANDIDATE_STATUS_LABELS,
  CANDIDATE_STATUS_VARIANTS,
  CONFLICT_REASON_LABELS,
  EXTRACTOR_LABELS,
  conflictFactLabel,
} from './memory-candidate-format';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';

function CandidateRejectForm(props: {
  busy: boolean;
  reason: string;
  onReasonChange: (value: string) => void;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  return (
    <div className="flex flex-wrap items-center gap-2">
      <Input
        aria-label="拒绝原因（可选）"
        placeholder="拒绝原因（可选）"
        className="h-8 min-w-[180px] flex-1"
        maxLength={200}
        value={props.reason}
        disabled={props.busy}
        onChange={(event) => props.onReasonChange(event.target.value)}
      />
      <Button size="sm" variant="destructive" disabled={props.busy} onClick={props.onConfirm}>
        确认拒绝
      </Button>
      <Button size="sm" variant="ghost" disabled={props.busy} onClick={props.onCancel}>
        取消
      </Button>
    </div>
  );
}

function CandidateActions(props: {
  candidate: MemoryCandidateWire;
  busy: boolean;
  onPromote: (id: string) => Promise<boolean>;
  onReject: (id: string, reason?: string) => Promise<boolean>;
}) {
  const [rejecting, setRejecting] = useState(false);
  const [reason, setReason] = useState('');
  if (props.candidate.status !== 'pending') {
    return props.candidate.statusReason ? <p className="text-xs text-muted-foreground">{props.candidate.statusReason}</p> : null;
  }
  if (rejecting) {
    return (
      <CandidateRejectForm
        busy={props.busy}
        reason={reason}
        onReasonChange={setReason}
        onCancel={() => setRejecting(false)}
        onConfirm={() => {
          void props.onReject(props.candidate.id, reason.trim() || undefined).then((ok) => {
            if (ok) {
              setRejecting(false);
              setReason('');
            }
          });
        }}
      />
    );
  }
  return (
    <div className="flex flex-wrap items-center gap-2">
      <Button size="sm" disabled={props.busy} onClick={() => void props.onPromote(props.candidate.id)}>
        <Check />
        晋升
      </Button>
      <Button size="sm" variant="outline" disabled={props.busy} onClick={() => setRejecting(true)}>
        <X />
        拒绝
      </Button>
    </div>
  );
}

function CandidateConflicts({ candidate, facts }: { candidate: MemoryCandidateWire; facts: MemoryFactWire[] }) {
  if (candidate.conflictsWith.length === 0) return null;
  return (
    <div className="rounded-lg border border-destructive/30 bg-destructive/5 px-3 py-2 text-xs text-destructive">
      <p className="font-medium">待确认语义冲突 · {candidate.conflictsWith.length} 条</p>
      <ul className="mt-1 flex list-disc flex-col gap-0.5 pl-4">
        {candidate.conflictsWith.map((conflict) => (
          <li key={`${conflict.factId}-${conflict.reason}`}>
            与{conflictFactLabel(facts, conflict.factId)} {CONFLICT_REASON_LABELS[conflict.reason]}（{factConfidencePercent(conflict.score)}
            ）
            {conflict.path && conflict.path.length > 0 && (
              <span className="ml-1 text-destructive/80">路径：{conflict.path.join(' → ')}</span>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}

/** 单条候选：状态/类型/来源徽标、原文、冲突列表与晋升/拒绝操作。 */
export default function MemoryCandidateRow(props: {
  candidate: MemoryCandidateWire;
  facts: MemoryFactWire[];
  busy: boolean;
  onPromote: (id: string) => Promise<boolean>;
  onReject: (id: string, reason?: string) => Promise<boolean>;
}) {
  const { candidate } = props;
  return (
    <li
      data-testid={`memory-candidate-${candidate.id}`}
      data-status={candidate.status}
      className="flex flex-col gap-2 rounded-xl border border-border/70 bg-card px-4 py-3"
    >
      <div className="flex flex-wrap items-center gap-2">
        <Badge variant={CANDIDATE_STATUS_VARIANTS[candidate.status]}>{CANDIDATE_STATUS_LABELS[candidate.status]}</Badge>
        <Badge variant="secondary">{CANDIDATE_KIND_LABELS[candidate.kind]}</Badge>
        {candidate.extractor && (
          <Badge variant="outline" title={candidate.extractorModel ? `模型：${candidate.extractorModel}` : undefined}>
            {EXTRACTOR_LABELS[candidate.extractor]}
          </Badge>
        )}
        <span className="text-[11px] text-muted-foreground">
          {memorySourceLabel(candidate.source)}来源 · 分数 {factConfidencePercent(candidate.score)} · 置信{' '}
          {factConfidencePercent(candidate.confidence)} · 出现 {candidate.seenCount} 次 · 更新于 {formatMemoryTime(candidate.updatedAt)}
        </span>
      </div>
      <p className="whitespace-pre-wrap text-sm leading-relaxed">{candidate.text}</p>
      {candidate.evidenceQuote && (
        <p className="rounded-md border border-border/60 bg-muted/20 px-2.5 py-1.5 text-xs text-muted-foreground">
          证据原句：「{candidate.evidenceQuote}」
        </p>
      )}
      {candidate.origin.excerpt && candidate.origin.excerpt !== candidate.text && (
        <p className="line-clamp-2 text-xs text-muted-foreground">来源片段：{candidate.origin.excerpt}</p>
      )}
      <CandidateConflicts candidate={candidate} facts={props.facts} />
      <CandidateActions candidate={candidate} busy={props.busy} onPromote={props.onPromote} onReject={props.onReject} />
    </li>
  );
}
