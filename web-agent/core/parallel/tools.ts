import type { PluginContext, ToolContext, ToolDef } from '../../kernel/plugin-api';
import { runDelegatedWaves } from './delegate';
import { runNativeWaves } from './native';
import type { ParallelRuntime } from './runtime';
import { normalizeParallelTasks, parallelToolSucceeded, planParallelWaves } from './tasks';
import { MAX_PARALLEL, type ParallelTaskSpec } from './types';

export function registerParallelTool(ctx: PluginContext, runtime: ParallelRuntime): void {
  ctx.register({ kind: 'tool', tool: parallelToolDef(runParallelHandler(ctx, runtime)) });
}

function parallelToolDef(handler: ToolDef['handler']): ToolDef {
  return {
    version: '2.0.0',
    permissions: ['network', 'delegate'],
    name: 'run_parallel',
    delegates: true,
    risk: 'low',
    costHint: 'high',
    sideEffect: 'external',
    limits: `一次最多 ${MAX_PARALLEL} 个并行子任务；成本 ≈ 多次 LLM 调用`,
    output:
      '{results: [{taskId, objective, ok, answer, toolCalls, tokensIn, tokensOut, cost, traceId, error?, cancelled?}], completed, failed, cancelled, status}',
    outputSchema: {
      type: 'object',
      required: ['results', 'completed', 'failed', 'cancelled', 'status'],
      properties: {
        results: { type: 'array' },
        completed: { type: 'integer' },
        failed: { type: 'integer' },
        cancelled: { type: 'integer' },
        status: { type: 'string' },
        summary: { type: 'string' },
        batchId: { type: 'string' },
        blackboardPrefix: { type: 'string' },
      },
    },
    timeoutMs: 240_000,
    description:
      '将任务拆分为多个子任务，按依赖关系分批并发委派子代理执行（互不污染上下文，独立产出后统一汇总）。' +
      '无 dependsOn 的任务同批并行；有 dependsOn 的任务等待上游完成后启动，并只接收上游的结构化结论。' +
      '用于：多个独立子问题、分阶段研究/分析、多个视角并行产出再交叉审查。结果按委派顺序返回，失败项带 error 不阻塞无关分支。',
    parameters: {
      type: 'object',
      properties: {
        tasks: {
          type: 'array',
          description: '并行子任务列表（2-8 个）',
          items: {
            type: 'object',
            properties: {
              id: { type: 'string', description: '可选任务标识（字母/数字/下划线/连字符，≤32）；供 dependsOn 引用' },
              objective: { type: 'string', description: '该子任务的目标（一句话，明确可交付）' },
              tools: { type: 'string', enum: ['read', 'all'], description: '工具白名单：read=只读（默认），all=全部工具' },
              plugins: { type: 'array', items: { type: 'string' }, description: '显式继承的父任务活动插件 ID' },
              dependsOn: {
                type: 'array',
                items: { type: 'string' },
                description: '可选：依赖的任务 id；上游全部成功后本任务才启动，并接收其结论文本',
              },
              publish: { type: 'boolean', description: '是否把成功结论写入会话共享黑板（默认 true）' },
            },
            required: ['objective'],
          },
        },
      },
      required: ['tasks'],
    },
    handler,
  };
}

function runParallelHandler(ctx: PluginContext, runtime: ParallelRuntime) {
  return async (args: { tasks?: ParallelTaskSpec[] }, tctx: ToolContext) => {
    const normalized = normalizeParallelTasks(Array.isArray(args.tasks) ? args.tasks : []);
    if (!normalized.tasks) return { ok: false, error: normalized.error };
    const tasks = normalized.tasks;
    const waves = planParallelWaves(tasks);
    if (!waves) return { ok: false, error: '任务依赖存在环，无法调度' };
    if (tctx.delegate) {
      const aggregate = await runDelegatedWaves(tctx, tasks, waves);
      const ok = parallelToolSucceeded(aggregate);
      return {
        ok,
        data: aggregate,
        ...(!ok ? { failure: { code: 'DELEGATION_INCOMPLETE', retryable: false, outcome: 'applied' as const } } : {}),
      };
    }
    return await runNativeHandler(ctx, runtime, tasks, waves, tctx);
  };
}

async function runNativeHandler(
  ctx: PluginContext,
  runtime: ParallelRuntime,
  tasks: Parameters<typeof runNativeWaves>[2],
  waves: string[][],
  tctx: ToolContext,
) {
  const native = await runNativeWaves(ctx, runtime, tasks, waves, tctx);
  if ('error' in native) return { ok: false, error: native.error };
  const ok = parallelToolSucceeded(native.aggregate);
  return {
    ok,
    data: {
      ...native.aggregate,
      batchId: native.batchId,
      blackboardPrefix: native.blackboardPrefix,
      summary: native.summary,
    },
    ...(!ok ? { failure: { code: 'DELEGATION_INCOMPLETE', retryable: false, outcome: 'applied' as const } } : {}),
  };
}
