import { useState } from 'react';
import { ScrollArea } from '@/components/ui/scroll-area';
import CachePolicyPanel from './stats/CachePolicyPanel';
import CacheRecoveryPanel from './stats/CacheRecoveryPanel';
import ClearCacheDialog from './stats/ClearCacheDialog';
import ContextLedger from './stats/ContextLedger';
import EcosystemLedger from './stats/EcosystemLedger';
import ProcessLedger from './stats/ProcessLedger';
import StatsError from './stats/StatsError';
import StatsHeader from './stats/StatsHeader';
import StatsLedgerStrip from './stats/StatsLedgerStrip';
import StatsSkeleton from './stats/StatsSkeleton';
import TaskProfileLedger from './stats/TaskProfileLedger';
import { useStatsData } from './stats/useStatsData';
import './stats/stats-theme.css';

export default function StatsView() {
  const { stats, error, clearing, reload, clearCache } = useStatsData();
  const [confirmOpen, setConfirmOpen] = useState(false);
  return (
    <ScrollArea className="stats-hub min-h-0 flex-1">
      <div className="stats-scroll">
        <StatsHeader clearing={clearing} onClear={() => setConfirmOpen(true)} />
        {error && <StatsError error={error} hasStats={Boolean(stats)} onRetry={() => void reload()} />}
        {!stats ? (
          !error && <StatsSkeleton />
        ) : (
          <>
            <StatsLedgerStrip stats={stats} />
            <div className="stats-pair">
              <CacheRecoveryPanel cache={stats.cache} />
              <ProcessLedger process={stats.process} />
            </div>
            <CachePolicyPanel />
            <TaskProfileLedger profile={stats.taskProfile} />
            <ContextLedger context={stats.context} />
            <EcosystemLedger ecosystem={stats.ecosystem} />
          </>
        )}
      </div>
      <ClearCacheDialog open={confirmOpen} clearing={clearing} onOpenChange={setConfirmOpen} onConfirm={() => void clearCache()} />
    </ScrollArea>
  );
}
