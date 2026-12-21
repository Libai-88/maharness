import { useState } from 'react';
import { toast } from 'sonner';
import { evolveApi, skillsApi } from '../../api';
import { skillsMarketApi } from '../../skills-market-api';
import type { SkillInfo, SkillProposal } from '../../types';

async function syncCatalog(): Promise<void> {
  const result = await skillsApi.sync();
  const installedCount = result.results.filter((item) => item.installed).length;
  const failed = result.results.filter((item) => !item.ok);
  if (failed.length) toast.error(`同步完成 ${installedCount} 个，${failed.length} 个失败：${failed[0].error ?? ''}`);
  else toast.success(installedCount ? `已安装 ${installedCount} 个技能` : '锁文件中的技能均已安装');
}

async function decideProposal(proposal: SkillProposal, action: 'accept' | 'reject'): Promise<void> {
  const result = action === 'accept' ? await evolveApi.accept(proposal.id) : await evolveApi.reject(proposal.id);
  if (!result.ok) throw new Error(result.error ?? '操作失败');
  toast.success(action === 'accept' ? `已采纳为技能：${proposal.name}` : '已忽略该提案');
}

async function importSkillFolder(path: string): Promise<void> {
  const { name } = await skillsApi.importFolder(path);
  toast.success(`已导入 ${name}`);
}

export function useSkillActions(load: () => Promise<void>, onUninstalled: (name: string) => void) {
  const [busy, setBusy] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<{ text: string; onOk: () => void } | null>(null);

  const run = async (key: string, action: () => Promise<void>) => {
    if (busy) return;
    setBusy(key);
    try {
      await action();
      await load();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(null);
    }
  };

  const sync = () => void run('sync', syncCatalog);

  const decide = (proposal: SkillProposal, action: 'accept' | 'reject') => void run(proposal.id, () => decideProposal(proposal, action));

  const install = (name: string) =>
    void run(name, async () => {
      await skillsApi.install(name);
      toast.success(`已安装 ${name}`);
    });

  const marketInstall = (id: string) =>
    void run(`market:${id}`, async () => {
      const result = await skillsMarketApi.install(id);
      toast.success(`已安装 ${result.name}`);
    });

  const importFolder = (path: string) => void run('import', () => importSkillFolder(path));

  const requestUninstall = (skill: SkillInfo) =>
    setConfirm({
      text: `卸载技能「${skill.name}」？它的说明文件会一起删掉。`,
      onOk: () => {
        void run(skill.name, async () => {
          await skillsApi.uninstall(skill.name);
          onUninstalled(skill.name);
        });
      },
    });

  const closeConfirm = () => setConfirm(null);

  return { busy, confirm, sync, decide, install, marketInstall, importFolder, requestUninstall, closeConfirm };
}
