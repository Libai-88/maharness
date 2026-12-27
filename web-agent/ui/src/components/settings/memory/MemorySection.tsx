import { Notice, SettingsHeading } from '../../settings-common';
import MemoryBlocksCard from './MemoryBlocksCard';
import MemoryConflictsCard from './MemoryConflictsCard';
import MemoryFactsCard from './MemoryFactsCard';
import MemoryGovernanceGroup from './MemoryGovernanceGroup';
import MemoryPortabilityCard from './MemoryPortabilityCard';
import MemoryStatsStrip from './MemoryStatsStrip';
import { MemoryCleanupDialog, MemoryFactDeleteDialog } from './MemoryDialogs';
import { useMemoryAdmin } from './useMemoryAdmin';
import { useMemoryActions } from './useMemoryActions';
import { useMemoryGovernanceActions } from './useMemoryGovernanceActions';

export default function MemorySection() {
  const admin = useMemoryAdmin();
  const ui = useMemoryActions(admin);
  const governanceUi = useMemoryGovernanceActions(admin);
  return (
    <div className="flex flex-col gap-5" data-testid="memory-section">
      <SettingsHeading index="04" title="记忆" description="管理跨会话长期记忆与每轮常驻的核心记忆块；对话与工具共享同一份本机数据。" />
      {admin.error && <Notice ok={false}>{admin.error}</Notice>}
      <MemoryStatsStrip stats={admin.data?.stats} />
      <MemoryGovernanceGroup admin={admin} ui={governanceUi} />
      <MemoryConflictsCard
        conflicts={admin.conflicts}
        maxTextLength={admin.data?.stats.limits.factTextMax ?? 1000}
        busy={admin.busy}
        onResolve={(conflict, action, text) => ui.resolveConflict(conflict.a.id, conflict.b.id, action, text)}
      />
      <MemoryFactsCard admin={admin} ui={ui} />
      <MemoryBlocksCard
        blocks={admin.blocks}
        limits={admin.data?.stats.limits}
        busy={admin.busy}
        onSave={ui.saveBlock}
        onDelete={ui.deleteBlock}
      />
      <MemoryPortabilityCard
        onApplied={async () => {
          await admin.reload();
        }}
      />
      <MemoryFactDeleteDialog
        target={ui.deleteTarget}
        busy={admin.busy}
        onCancel={ui.cancelDelete}
        onConfirm={() => void ui.confirmDelete()}
      />
      <MemoryCleanupDialog
        open={ui.cleanupOpen}
        stats={admin.data?.stats}
        busy={admin.busy}
        onCancel={ui.cancelCleanup}
        onConfirm={() => void ui.confirmCleanup()}
      />
    </div>
  );
}
