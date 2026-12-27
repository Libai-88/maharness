import { useState } from 'react';
import { toast } from 'sonner';
import { evolveApi, skillsApi } from '../../api';
import { extractSkillReview, skillInstallApi, skillSecurityApi } from '../../skill-security-api';
import type { SkillInfo, SkillProposal } from '../../types';
import type { RiskReviewModalState } from '../skill-security/SkillRiskDialog';

type RunFn = (key: string, action: () => Promise<void>) => Promise<void>;
type ReviewModalSetter = (state: RiskReviewModalState | null) => void;

type ActionOutcome = string | void;

async function runReviewedAction(
  label: string,
  action: (ack: boolean) => Promise<ActionOutcome>,
  onSuccess: (detail?: string) => void,
  setReviewModal: ReviewModalSetter,
): Promise<void> {
  try {
    const detail = await action(false);
    onSuccess(detail || undefined);
  } catch (err) {
    const review = extractSkillReview(err);
    if (!review) throw err;
    const canAck = review.review.decision.decision === 'ack-required';
    setReviewModal({
      title: canAck ? '技能安全审查：需要确认风险' : '安全策略已阻断本次安装',
      report: review.review.report,
      decision: review.review.decision,
      mode: canAck ? 'confirm' : 'preview',
      onConfirm: canAck
        ? async () => {
            const detail = await action(true);
            toast.success(detail ? `已确认风险并完成${label}：${detail}` : `已确认风险并完成${label}`);
            onSuccess(detail || undefined);
          }
        : undefined,
    });
  }
}

function useReviewRunner(load: () => Promise<void>) {
  const [reviewModal, setReviewModal] = useState<RiskReviewModalState | null>(null);
  const runReviewed = (key: string, label: string, action: (ack: boolean) => Promise<ActionOutcome>, run: RunFn, successText: string) =>
    void run(key, async () => {
      await runReviewedAction(label, action, (detail) => toast.success(detail ?? successText), setReviewModal);
      await load();
    });
  return { reviewModal, setReviewModal, runReviewed };
}

interface SyncResultRow {
  ok: boolean;
  error?: string;
}

function syncSummaryText(results: readonly SyncResultRow[]): string {
  const failed = results.filter((item) => !item.ok);
  const okCount = results.length - failed.length;
  if (!failed.length) return results.length ? `同步完成 ${okCount} 个` : '技能同步完成';
  return `同步完成 ${okCount} 个，${failed.length} 个失败：${failed[0].error ?? '未知错误'}`;
}

function syncAction(ack: boolean): Promise<string> {
  if (ack) {
    return skillInstallApi.syncLock().then((res) => syncSummaryText(res.results));
  }
  return skillsApi.sync().then((result) => syncSummaryText(result.results));
}

function makeImportFolder(runReviewed: ReturnType<typeof useReviewRunner>['runReviewed'], run: RunFn) {
  return (path: string) =>
    runReviewed(
      'import',
      '导入',
      (ack) => skillInstallApi.importFolder(path, ack).then((res) => `已导入 ${res.name || path}`),
      run,
      '技能导入成功',
    );
}

function makePreviewOnline(run: RunFn, setReviewModal: ReviewModalSetter) {
  return (id: string) =>
    void run(`preview:${id}`, async () => {
      const res = await skillSecurityApi.previewOnline(id);
      setReviewModal({ title: `安装前安全预检：${id}`, report: res.report, decision: res.decision, mode: 'preview' });
    });
}

function makeDecide(run: RunFn, load: () => Promise<void>, onProposalSettled?: (id: string) => void) {
  return (proposal: SkillProposal, action: 'accept' | 'reject') =>
    void run(proposal.id, async () => {
      const result = action === 'accept' ? await evolveApi.accept(proposal.id) : await evolveApi.reject(proposal.id);
      if (!result.ok) throw new Error(result.error ?? '操作失败');
      toast.success(action === 'accept' ? `已采纳为技能：${proposal.name}` : '已忽略该提案');
      onProposalSettled?.(proposal.id);
      await load();
    });
}

export function useSkillActions(
  load: () => Promise<void>,
  onUninstalled: (name: string) => void,
  onProposalSettled?: (id: string) => void,
) {
  const [busy, setBusy] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<{ text: string; onOk: () => void } | null>(null);
  const { reviewModal, setReviewModal, runReviewed } = useReviewRunner(load);

  const run: RunFn = async (key, action) => {
    if (busy) return;
    setBusy(key);
    try {
      await action();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(null);
    }
  };

  const decide = makeDecide(run, load, onProposalSettled);
  const previewOnline = makePreviewOnline(run, setReviewModal);
  const importFolder = makeImportFolder(runReviewed, run);

  const requestUninstall = (skill: SkillInfo) =>
    setConfirm({
      text: `卸载技能「${skill.name}」？它的说明文件会一起删掉。`,
      onOk: () => {
        void run(skill.name, async () => {
          await skillsApi.uninstall(skill.name);
          onUninstalled(skill.name);
          await load();
        });
      },
    });

  return {
    busy,
    confirm,
    reviewModal,
    setReviewModal,
    sync: () => runReviewed('sync', '技能同步', syncAction, run, '技能同步完成'),
    decide,
    install: (name: string) =>
      runReviewed(name, '安装', (ack) => skillInstallApi.installLocalMarket(name, ack).then(() => undefined), run, `已安装 ${name}`),
    marketInstall: (id: string) =>
      runReviewed(`market:${id}`, '安装', (ack) => skillInstallApi.installOnlineMarket(id, ack).then(() => undefined), run, `已安装 ${id}`),
    previewOnline,
    importFolder,
    requestUninstall,
    closeConfirm: () => setConfirm(null),
  };
}
