import { useState } from 'react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Spinner } from '@/components/ui/spinner';
import type { GateDecision, SkillRiskReport } from '../../skill-security-api';
import { RiskReportView } from './RiskReportView';

export interface RiskReviewModalState {
  title: string;
  report: SkillRiskReport;
  decision: GateDecision;
  mode: 'confirm' | 'preview';
  onConfirm?: () => Promise<void>;
}

function describeState(state: RiskReviewModalState | null): string {
  if (!state) return '';
  if (state.decision.decision === 'block') return '该技能命中阻断级风险或签名强制策略，已被安全门禁拒绝安装（文件未落盘到技能目录）。';
  if (state.mode === 'confirm' && state.decision.decision === 'ack-required') {
    return '该技能存在高危风险项。安装后技能将按你的本机权限运行，请确认你信任其内容后再继续。';
  }
  return '以下为安装前静态安全预检结果（只读分析，未安装任何文件）。';
}

function DialogActions({
  canAck,
  isBlock,
  ackBusy,
  onClose,
  onConfirmAck,
}: {
  canAck: boolean;
  isBlock: boolean;
  ackBusy: boolean;
  onClose: () => void;
  onConfirmAck: () => void;
}) {
  const hint = canAck ? '只有你主动点击确认，才会重新提交安装。' : isBlock ? '可在 设置 → 权限与审计 → 技能供应链安全 调整阈值策略。' : '';
  return (
    <DialogFooter className="gap-2 sm:justify-between">
      <span className="text-muted-foreground text-xs">{hint}</span>
      <div className="flex items-center gap-2">
        <Button type="button" variant="outline" disabled={ackBusy} onClick={onClose}>
          {canAck ? '取消安装' : '关闭'}
        </Button>
        {canAck ? (
          <Button type="button" variant="destructive" disabled={ackBusy} onClick={onConfirmAck}>
            {ackBusy ? <Spinner data-icon="inline-start" /> : null}
            我已审查风险，仍然安装
          </Button>
        ) : null}
      </div>
    </DialogFooter>
  );
}

export function SkillRiskDialog({ state, onClose }: { state: RiskReviewModalState | null; onClose: () => void }) {
  const [ackBusy, setAckBusy] = useState(false);
  const canAck = state?.mode === 'confirm' && state.decision.decision === 'ack-required' && Boolean(state.onConfirm);

  async function confirmAck() {
    if (!state?.onConfirm || ackBusy) return;
    setAckBusy(true);
    try {
      await state.onConfirm();
      onClose();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err));
    } finally {
      setAckBusy(false);
    }
  }

  return (
    <Dialog
      open={state !== null}
      onOpenChange={(open) => {
        if (!open && !ackBusy) onClose();
      }}
    >
      <DialogContent className="max-w-2xl sm:max-w-3xl" data-testid="skill-risk-dialog">
        <DialogHeader>
          <DialogTitle>{state?.title ?? '技能安全审查'}</DialogTitle>
          <DialogDescription>{describeState(state)}</DialogDescription>
        </DialogHeader>
        {state ? (
          <div className="max-h-[60vh] overflow-y-auto pr-1">
            <RiskReportView report={state.report} decision={state.decision} />
          </div>
        ) : null}
        <DialogActions
          canAck={Boolean(canAck)}
          isBlock={state?.decision.decision === 'block'}
          ackBusy={ackBusy}
          onClose={onClose}
          onConfirmAck={() => void confirmAck()}
        />
      </DialogContent>
    </Dialog>
  );
}
