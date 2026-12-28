import MemoryCandidatesCard from './MemoryCandidatesCard';
import MemoryEmbeddingCard from './MemoryEmbeddingCard';
import MemoryForgetCard from './MemoryForgetCard';
import MemoryPolicyCard from './MemoryPolicyCard';
import MemoryQualityCard from './MemoryQualityCard';
import type { MemoryAdminState } from './useMemoryAdmin';
import type { MemoryGovernanceUi } from './useMemoryGovernanceActions';

/** 记忆治理区：治理策略、候选队列、遗忘队列与本地 embedding 设置。 */
export default function MemoryGovernanceGroup({ admin, ui }: { admin: MemoryAdminState; ui: MemoryGovernanceUi }) {
  const governance = admin.governance;
  if (!governance) return null;
  return (
    <>
      <MemoryPolicyCard overview={governance} busy={admin.busy} onSave={ui.updatePolicy} />
      <MemoryCandidatesCard
        candidates={governance.candidates.items}
        stats={governance.candidates.stats}
        facts={admin.data?.facts ?? []}
        busy={admin.busy}
        onExtract={ui.extract}
        onAnalyze={ui.analyze}
        onPromote={ui.promote}
        onReject={ui.reject}
      />
      <MemoryQualityCard busy={admin.busy} onRun={ui.runBenchmark} />
      <MemoryForgetCard
        queue={governance.forget}
        defaultStaleDays={governance.policy.staleDays}
        busy={admin.busy}
        onScan={ui.scanForget}
        onKeep={ui.keepForget}
        onForget={ui.forgetItem}
      />
      <MemoryEmbeddingCard view={governance.embedding} busy={admin.busy} onSave={ui.saveEmbedding} />
    </>
  );
}
