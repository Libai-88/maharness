import { useState } from 'react';
import { AnimatePresence, m } from 'motion/react';
import { rise } from '../../motion/tokens';
import type { ApprovalItem } from '../../types';
import { approvalOwnerLabel } from '../../approval-owner';
import { approvalHead } from '../../voice';
import { LockKeyhole as IconLock } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Item, ItemActions, ItemContent, ItemDescription, ItemGroup, ItemMedia, ItemTitle } from '@/components/ui/item';
import { Spinner } from '@/components/ui/spinner';

type Decision = 'approve' | 'reject';

function ApprovalWaitBadge({ approval, nowTick }: { approval: ApprovalItem; nowTick: number }) {
  const owner = approvalOwnerLabel(approval);
  const createdAt = approval.createdAt;
  if (!owner && typeof createdAt !== 'number') return null;
  const waited =
    typeof createdAt === 'number'
      ? nowTick - createdAt < 60_000
        ? `等了 ${Math.max(1, Math.round((nowTick - createdAt) / 1000))} 秒`
        : `等了 ${Math.floor((nowTick - createdAt) / 60_000)} 分钟`
      : '';
  const remaining =
    typeof approval.expiresAt === 'number' && approval.expiresAt > nowTick
      ? ` · 还剩 ${Math.max(1, Math.ceil((approval.expiresAt - nowTick) / 60_000))} 分钟`
      : '';
  return (
    <Badge variant="secondary" className="font-normal">
      {owner}
      {waited}
      {remaining}
    </Badge>
  );
}

function ApprovalRow({
  approval,
  nowTick,
  pending,
  onDecision,
}: {
  approval: ApprovalItem;
  nowTick: number;
  pending?: Decision;
  onDecision: (decision: Decision) => void;
}) {
  return (
    <Item variant="outline" data-testid="approval-card" className="chat-approval-card">
      <ItemMedia variant="icon" className="chat-approval-icon">
        <IconLock />
      </ItemMedia>
      <ItemContent className="min-w-0">
        <ItemTitle className="chat-approval-title flex-wrap">
          {approvalHead(approval.name).title} · {approvalHead(approval.name).sub}
          <ApprovalWaitBadge approval={approval} nowTick={nowTick} />
        </ItemTitle>
        <ItemDescription className="chat-approval-desc line-clamp-none whitespace-pre-wrap break-all text-xs">
          {approval.summary}
        </ItemDescription>
      </ItemContent>
      <ItemActions className="chat-approval-actions ml-auto">
        <Button size="sm" disabled={!!pending} onClick={() => onDecision('approve')}>
          {pending === 'approve' && <Spinner data-icon="inline-start" />}
          允许本次
        </Button>
        <Button variant="outline" size="sm" disabled={!!pending} onClick={() => onDecision('reject')}>
          {pending === 'reject' && <Spinner data-icon="inline-start" />}
          拒绝
        </Button>
      </ItemActions>
    </Item>
  );
}

export default function ApprovalList({
  approvals,
  nowTick,
  onApproval,
}: {
  approvals: ApprovalItem[];
  nowTick: number;
  onApproval: (id: string, approved: boolean) => void;
}) {
  const [pending, setPending] = useState<Record<string, Decision>>({});
  if (!approvals.length) return null;
  const decide = (id: string, decision: Decision) => {
    setPending((current) => ({ ...current, [id]: decision }));
    onApproval(id, decision === 'approve');
  };
  return (
    <div className="chat-approval-group flex min-w-0 flex-col gap-1.5">
      <p className="chat-approval-head flex items-center gap-1.5 text-[11px] font-medium text-state-warning">
        待处理 {approvals.length} 项
      </p>
      <ItemGroup className="chat-approval-list gap-2">
        <AnimatePresence initial={false}>
          {approvals.map((approval) => (
            <m.div
              key={approval.id}
              data-motion="approval-card"
              className="min-w-0"
              layout="position"
              variants={rise}
              initial="hidden"
              animate="visible"
              exit="exit"
            >
              <ApprovalRow
                approval={approval}
                nowTick={nowTick}
                pending={pending[approval.id]}
                onDecision={(decision) => decide(approval.id, decision)}
              />
            </m.div>
          ))}
        </AnimatePresence>
      </ItemGroup>
    </div>
  );
}
