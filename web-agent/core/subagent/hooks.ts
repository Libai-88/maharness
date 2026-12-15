import type { PluginContext } from '../../kernel/plugin-api';
import { REVIEWER_SYSTEM_PROMPT } from './prompts';
import type { SubagentRuntime } from './runtime';

export function registerSubagentHooks(ctx: PluginContext, runtime: SubagentRuntime): void {
  ctx.register({
    kind: 'role',
    role: {
      id: 'reviewer',
      name: '独立审查者',
      description:
        '独立审查者：以全新上下文审查产出，只标记正确性与需求符合度缺陷，结论以只读取证为准。移交给 reviewer 后会话由审查者接管（只读工具）。',
      systemPrompt: runtime.withUserRules(REVIEWER_SYSTEM_PROMPT),
      tools: 'readonly',
    },
  });
  ctx.register({
    kind: 'persona',
    persona: {
      id: 'subagent-rules',
      name: '子代理使用规则',
      description: '引导 LLM 在合适的场景委派子代理',
      priority: 6,
      content: [
        '子代理使用规则：',
        '独立子任务可用 run_subagent；默认只读，tools="all" 可放开写操作。',
        'run_review 适合对重要交付物做独立正确性审查；fail 或 critical issue 先修订。',
      ].join('\n'),
    },
  });
}
