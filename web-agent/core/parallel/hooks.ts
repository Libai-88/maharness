import type { PluginContext } from '../../kernel/plugin-api';

export function registerParallelHooks(ctx: PluginContext): void {
  ctx.register({
    kind: 'persona',
    persona: {
      id: 'parallel-rules',
      name: '并行执行规则',
      description: '引导 LLM 对可分解的独立任务使用并行委派',
      priority: 6,
      content: [
        '并行执行规则：',
        '多个相互独立的子任务优先用 run_parallel；有依赖的任务用 dependsOn 表达。',
        '结果包含各自 traceId 与结论，采信前可核对引用内容。',
      ].join('\n'),
    },
  });
}
