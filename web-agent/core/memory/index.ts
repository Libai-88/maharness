/**
 * core/memory/index.ts —— 长期记忆插件入口
 * runtime 负责持久化与租户上限，hooks 负责注入/教训，tools 负责读写工具。
 */
import type { Plugin } from '../../kernel/plugin-api';
import { MemoryAdminService } from './admin';
import { createMemoryRuntime } from './runtime';
import { registerMemoryHooks } from './hooks';
import { registerMemoryTools } from './tools';
import type { MemoryGovernanceService } from './governance';
import { createGatewayMemoryLlm } from './llm-gateway';
import type { ProviderGateway } from './sdk';

export { cosineSimilarity, memoryScore } from './scoring';
export type {
  MemoryBlockView,
  MemoryCleanupMode,
  MemoryFactCreateInput,
  MemoryFactFilter,
  MemoryFactPatch,
  MemoryFactStatus,
  MemoryFactView,
  MemoryLimits,
  MemoryListQuery,
  MemoryListResult,
  MemoryStats,
} from './admin-types';

export type {
  MemoryCandidate,
  MemoryCandidateConflict,
  MemoryCandidateKind,
  MemoryCandidateListResult,
  MemoryCandidateQuery,
  MemoryCandidateStats,
  MemoryCandidateStatus,
  MemoryExtractInput,
  MemoryExtractResult,
  MemoryGovernanceOverview,
  MemoryGovernancePolicy,
  MemoryPromotionResult,
} from './governance-types';
export type {
  MemoryEmbeddingBudgetView,
  MemoryEmbeddingConfig,
  MemoryEmbeddingUsage,
  MemoryEmbeddingView,
} from './embedding-types';
export type {
  ForgetQueueListResult,
  ForgetQueueReason,
  ForgetQueueStatus,
  MemoryForgetItem,
} from './forget-types';
export type { MemoryGovernanceService };

export default {
  id: 'memory',
  name: '长期记忆',
  version: '0.4.0',
  onLoad(ctx) {
    const runtime = createMemoryRuntime(ctx);
    const gateway = () => ctx.kernel?.plugins?.resolveService('service:provider-gateway') as ProviderGateway | undefined;
    const admin = new MemoryAdminService(runtime, Date.now, createGatewayMemoryLlm(gateway));
    ctx.register({ kind: 'service', service: { id: 'memory', instance: admin } });
    registerMemoryHooks(ctx, runtime, admin.governance);
    registerMemoryTools(ctx, runtime);
    ctx.logger.info(
      `工具就绪: remember_fact / recall_facts / forget_fact + set/list/delete_memory_block（facts ${runtime.facts.length} 条 · blocks ${Object.keys(runtime.blocks).length} 个，记忆治理/候选抽取/遗忘队列已启用）`,
    );
  },
} satisfies Plugin;
