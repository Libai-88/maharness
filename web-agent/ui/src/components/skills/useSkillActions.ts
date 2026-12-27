import { useState } from 'react';
import { toast } from 'sonner';
import { evolveApi, skillsApi } from '../../api';
import { extractSkillReview, skillInstallApi, skillSecurityApi } from '../../skill-security-api';
import type { SkillInfo, SkillProposal } from '../../types';
import type { RiskReviewModalState } from '../skill-security/SkillRiskDialog';

type RunFn = (key: string, action: () => Promise<void>) => Promise<void>;
type ReviewModalSetter = (state: RiskReviewModalState | null) => void;

async function runReviewedAction(
  label: string,
  action: (ack: boolean) => Promise<void>,
  onSuccess: () => void,
  setReviewModal: ReviewModalSetter,
): Promise<void> {
  try {
    await action(false);
    onSuccess();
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
            await action(true);
            toast.success(`已确认风险并完成${label}`);
            onSuccess();
          }
        : undefined,
    });
  }
}

function useReviewRunner(load: () => Promise<void>) {
  const [reviewModal, setReviewModal] = useState<RiskReviewModalState | null>(null);
  const runReviewed = (key: string, label: string, action: (ack: boolean) => Promise<void>, run: RunFn, successText: string) =>
    void run(key, async () => {
      await runReviewedAction(label, action, () => toast.success(successText), setReviewModal);
      await load();
    });
  return { reviewModal, setReviewModal, runReviewed };
}

function syncAction(ack: boolean): Promise<void> {
  return ack
    ? skillInstallApi.syncLock().then((res) => {
        const failed = res.results.filter((r) => !r.ok);
        if (failed.length) throw new Error(failed[0].error ?? '部分技能同步失败');
      })
    : skillsApi.sync().then((result) => {
        const failed = result.results.filter((item) => !item.ok);
        if (failed.length) throw new Error(failed[0].error ?? '同步失败');
      });
}

export function useSkillActions(load: () => Promise<void>, onUninstalled: (name: string) => void) {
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

  const decide = (proposal: SkillProposal, action: 'accept' | 'reject') =>
    void run(proposal.id, async () => {
      const result = action === 'accept' ? await evolveApi.accept(proposal.id) : await evolveApi.reject(proposal.id);
      if (!result.ok) throw new Error(result.error ?? '操作失败');
      toast.success(action === 'accept' ? `已采纳为技能：${proposal.name}` : '已忽略该提案');
    });

  const previewOnline = (id: string) =>
    void run(`preview:${id}`, async () => {
      const res = await skillSecurityApi.previewOnline(id);
      setReviewModal({ title: `安装前安全预检：${id}`, report: res.report, decision: res.decision, mode: 'preview' });
    });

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
    importFolder: (path: string) =>
      runReviewed('import', '导入', (ack) => skillInstallApi.importFolder(path, ack).then(() => undefined), run, '技能导入成功'),
    requestUninstall,
    closeConfirm: () => setConfirm(null),
  };
}
