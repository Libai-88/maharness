import type { PluginContext } from '../../kernel/plugin-api';
import { acceptProposal, rejectProposal, removeProposal } from './acceptance';
import { proposeFromFinding } from './finding';
import type { ProposalRepo } from './proposals';
import type { EvolveStateStore } from './state';
import type { FindingInput } from './types';

export interface EvolveServiceDeps {
  repo: ProposalRepo;
  store: EvolveStateStore;
  skills(): { invalidateCache?: () => void } | undefined;
}

export function createEvolveService(ctx: PluginContext, deps: EvolveServiceDeps) {
  const acceptance = { ctx, repo: deps.repo, store: deps.store, skills: deps.skills };
  return {
    list: (tenantId?: string) => deps.repo.load(tenantId),
    toolStats: () => deps.store.state.toolStats,
    proposeFromFinding: (input: FindingInput, tenantId = 'default') => proposeFromFinding(deps.repo, input, tenantId),
    accept: (id: string, tenantId = 'default') => acceptProposal(id, tenantId, acceptance),
    reject: (id: string, tenantId = 'default') => rejectProposal(id, tenantId, acceptance),
    remove: (id: string, tenantId = 'default') => removeProposal(id, tenantId, acceptance),
  };
}
