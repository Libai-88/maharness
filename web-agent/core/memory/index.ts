/**
 * core/memory/index.ts —— 长期记忆插件入口
 * runtime 负责持久化与租户上限，hooks 负责注入/教训，tools 负责读写工具。
 */
import type { Plugin } from '../../kernel/plugin-api';
import { createMemoryRuntime } from './runtime';
import { registerMemoryHooks } from './hooks';
import { registerMemoryTools } from './tools';

export { cosineSimilarity, memoryScore } from './scoring';

export default {
  id: 'memory',
  name: '长期记忆',
  version: '0.1.0',
  onLoad(ctx) {
    const runtime = createMemoryRuntime(ctx);
    registerMemoryHooks(ctx, runtime);
    registerMemoryTools(ctx, runtime);
    ctx.logger.info(
      `工具就绪: remember_fact / recall_facts / forget_fact + set/list/delete_memory_block（facts ${runtime.facts.length} 条 · blocks ${Object.keys(runtime.blocks).length} 个，分层记忆已启用）`,
    );
  },
} satisfies Plugin;
