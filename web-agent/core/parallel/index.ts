/**
 * core/parallel/index.ts —— 多会话并行插件
 * 第一性原理：Agent 循环（决策→动作→观测）是独立的可组合单元——多个独立任务
 * 不需要排队等待，并发委派多个子代理循环并行执行（各自独立 traceId/history），
 * Promise.allSettled 全量汇总结论，父代理审查汇总。
 * 与 run_subagent 的分工：run_subagent = 单个委派（可穿插主线）；run_parallel =
 * 批量并行委派（多个独立子任务一次并发跑完，适合"拆分为 N 个独立部分"的任务）。
 */
import type { Plugin } from '../../kernel/plugin-api';
import { registerParallelHooks } from './hooks';
import { createParallelRuntime } from './runtime';
import { registerParallelTool } from './tools';

export type {
  NormalizedParallelTask,
  ParallelAggregate,
  ParallelTaskResult,
  ParallelTaskSpec,
} from './types';
export {
  aggregateParallelResults,
  composeDependencyContext,
  normalizeParallelTasks,
  parallelToolSucceeded,
  planParallelWaves,
  splitBudget,
} from './tasks';

export default {
  id: 'parallel',
  name: '多会话并行',
  version: '0.1.0',
  onLoad(ctx) {
    const runtime = createParallelRuntime(ctx);
    registerParallelTool(ctx, runtime);
    registerParallelHooks(ctx);
    ctx.logger.info('工具就绪: run_parallel（多会话并行：并发子代理 + 独立轨迹 + 统一汇总）');
  },
} satisfies Plugin;
