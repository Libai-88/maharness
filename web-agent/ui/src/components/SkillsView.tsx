import { useState } from 'react';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { SkillRiskDialog } from './skill-security/SkillRiskDialog';
import { useSkillsCatalog } from '../hooks/use-skills-catalog';
import SkillProofSection from './skills/SkillProofCard';
import SkillGuideSheet from './skills/SkillGuideSheet';
import SkillsBindingList from './skills/SkillsBindingList';
import SkillsConfirmDialog from './skills/SkillsConfirmDialog';
import SkillsEmpty from './skills/SkillsEmpty';
import SkillsIndexBand from './skills/SkillsIndexBand';
import SkillsMarketList from './skills/SkillsMarketList';
import SkillsOnlineMarket from './skills/SkillsOnlineMarket';
import SkillsShelves from './skills/SkillsShelves';
import SkillsSkeleton from './skills/SkillsSkeleton';
import { countBySource, countUsed, matchesSkill } from './skills/skills-utils';
import { useSkillActions } from './skills/useSkillActions';
import { useSkillGuide } from './skills/useSkillGuide';
import './skills/skills-theme.css';

interface BodyProps {
  catalog: ReturnType<typeof useSkillsCatalog>;
  guide: ReturnType<typeof useSkillGuide>;
  actions: ReturnType<typeof useSkillActions>;
  query: string;
  setQuery: (value: string) => void;
}

function SkillsBody({ catalog, guide, actions, query, setQuery }: BodyProps) {
  const { installed, market, lock, lockFile, lockValidation, usage, proposals, error } = catalog;
  const keyword = query.trim().toLowerCase();
  const matchedInstalled = installed.filter((skill) => matchesSkill(skill, keyword)).length;
  const matchedMarket = market.filter((skill) => matchesSkill(skill, keyword)).length;
  return (
    <>
      <SkillsIndexBand
        installedCount={installed.length}
        usedCount={countUsed(installed, usage)}
        sourceCounts={countBySource(installed)}
        query={query}
        keyword={keyword}
        matchedInstalled={matchedInstalled}
        matchedMarket={matchedMarket}
        busy={actions.busy !== null}
        onQueryChange={setQuery}
        onImport={actions.importFolder}
      />
      {error && (
        <Alert variant="destructive" className="skills-alert skills-alert--danger">
          <AlertTitle>技能加载失败</AlertTitle>
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      )}
      <SkillProofSection proposals={proposals} busy={actions.busy} onDecide={actions.decide} />
      {lock.length > 0 && (
        <SkillsBindingList
          lockFile={lockFile}
          lock={lock}
          lockValidation={lockValidation}
          keyword={keyword}
          busy={actions.busy}
          onSync={actions.sync}
        />
      )}
      <SkillsShelves
        installed={installed}
        keyword={keyword}
        usage={usage}
        busy={actions.busy}
        onOpen={(skill) => void guide.readGuide(skill)}
        onUninstall={actions.requestUninstall}
      />
      {matchedInstalled === 0 && <SkillsEmpty keyword={keyword} query={query} />}
      {market.length > 0 && <SkillsMarketList market={market} keyword={keyword} busy={actions.busy} onInstall={actions.install} />}
      <SkillsOnlineMarket busy={actions.busy} onInstall={actions.marketInstall} onPreview={actions.previewOnline} />
    </>
  );
}

export default function SkillsView({ workspaceId }: { workspaceId?: string; workspaceName?: string }) {
  const catalog = useSkillsCatalog(workspaceId);
  const guide = useSkillGuide(workspaceId);
  const actions = useSkillActions(catalog.load, guide.dismissUninstalled, (id) =>
    catalog.setProposals((prev) => prev.filter((item) => item.id !== id)),
  );
  const [query, setQuery] = useState('');
  return (
    <div className="skills-hub skills-root">
      {catalog.loading ? (
        <SkillsSkeleton />
      ) : (
        <SkillsBody catalog={catalog} guide={guide} actions={actions} query={query} setQuery={setQuery} />
      )}
      <SkillGuideSheet
        selected={guide.selected}
        guide={guide.guide}
        guideError={guide.guideError}
        usage={catalog.usage}
        onOpenChange={guide.closeGuide}
        onReload={guide.reloadGuide}
      />
      <SkillsConfirmDialog confirm={actions.confirm} onClose={actions.closeConfirm} />
      <SkillRiskDialog state={actions.reviewModal} onClose={() => actions.setReviewModal(null)} />
    </div>
  );
}
