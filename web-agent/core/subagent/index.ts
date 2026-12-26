/**
 * core/subagent/index.ts —— 子代理插件（LLM 第 6 项能力：sub-agents）
 * 底层逻辑：Agent 循环（决策→动作→观测）是独立的可组合单元。
 * 复杂任务可以由父代理拆分为多个子代理并行/分工执行，互不污染上下文，
 * 子代理独立产出结果后由父代理汇总审查——分担压力、互相审查。
 * 实现：复用 AgentRunner 开独立循环（独立 traceId/history/scratchpad），
 *       默认只读工具白名单（子代理不改世界，只侦查与计算），轮数由委派参数控制。
 */
import type { Plugin } from '../../kernel/plugin-api';
import { createSubagentRuntime } from './runtime';
import { registerSubagentTool } from './tools-subagent';
import { registerReviewTool } from './tools-review';
import { registerSubagentHooks } from './hooks';
import { LocalEngineRuntime } from './external/local-engine-runtime';
import { registerExternalAgentTool } from './external/tool';

export { parseReview } from './review-parse';

export default {
  id: 'subagent',
  name: '子代理',
  version: '0.1.0',
  onLoad(ctx) {
    const runtime = createSubagentRuntime(ctx);
    registerSubagentTool(ctx, runtime);
    registerReviewTool(ctx, runtime);
    registerSubagentHooks(ctx, runtime);
    const localEngines = new LocalEngineRuntime();
    const initial = localEngines.applyConfig(ctx.kernel.config.get<unknown>('externalAgents', []));
    ctx.provide('service:local-engines', {
      snapshot: () => localEngines.snapshot(),
      probe: (id: string) => localEngines.probe(id),
      run: (id: string, req: import('./external/types').ExternalAgentRunRequest) => localEngines.run(id, req),
    });
    let disposeTools = registerExternalAgentTool(ctx, () => localEngines.adapters());
    ctx.watchConfig('externalAgents', (value) => {
      const next = localEngines.applyConfig(value);
      disposeTools();
      disposeTools = registerExternalAgentTool(ctx, () => localEngines.adapters());
      ctx.logger.info(
        `外部代理配置已更新：启用 ${next.enabled} 个，可写 ${next.writable} 个${next.errors.length ? `（忽略 ${next.errors.length} 个无效项）` : ''}`,
      );
    });
    ctx.logger.info(
      initial.enabled
        ? `工具就绪: run_subagent / run_external_agent${initial.writable ? ' / apply_external_changes' : ''}（已启用外部代理 ${initial.enabled} 个，可写 ${initial.writable} 个）`
        : '工具就绪: run_subagent（子代理：独立循环 + 只读白名单 + 自我审查）',
    );
  },
} satisfies Plugin;
