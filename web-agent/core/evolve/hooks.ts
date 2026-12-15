import type { AgentRunSummary, PluginContext } from '../../kernel/plugin-api';
import type { ProposalRepo } from './proposals';
import { classifyRun } from './signals';
import type { EvolveStateStore } from './state';

export interface EvolveHookDeps {
  repo: ProposalRepo;
  store: EvolveStateStore;
  enabled: boolean;
  auto: boolean;
  minFailures: number;
}

export function registerEvolveHooks(ctx: PluginContext, deps: EvolveHookDeps): void {
  const handleRunFinished = (summary: AgentRunSummary) => {
    if (!deps.enabled || !deps.auto) return;
    const tenantId = summary.tenantId ?? 'default';
    const signal = classifyRun(summary, deps.store, deps.minFailures);
    if (!signal) return;
    const question = String(summary.question ?? '').trim();
    deps.repo.upsert({
      signals: signal.signals,
      name: signal.name,
      description: signal.description,
      reason: signal.reason,
      body: deps.repo.draftBody(signal, question),
      question,
      evidence: Object.keys(summary.failedTools).length ? `失败统计: ${JSON.stringify(summary.failedTools)}` : undefined,
      tenantId,
    });
  };
  ctx.on('agent.run.finished', (event) => {
    try {
      handleRunFinished((event as { data: AgentRunSummary }).data);
    } catch {
      /* 进化失败绝不影响对话 */
    }
  });
  registerPersona(ctx);
}

function registerPersona(ctx: PluginContext): void {
  ctx.register({
    kind: 'persona',
    persona: {
      id: 'evolve-rules',
      name: '自进化规则',
      description: '任务完成后何时提议沉淀技能',
      priority: 8,
      content: [
        '自进化规则：',
        '1. 任务完成时，如果本次有用户特别强调的要求、或某个工具反复失败后才摸索出正确做法、或这是重复出现的流程——主动用一句话询问用户是否沉淀为技能；',
        '2. 用户同意后才调用 propose_skill 产出提案（草稿写清楚「何时使用/步骤/禁止事项」），并告知用户提案可在「技能」页采纳；',
        '3. 不要为一次性、上下文特殊的问答提提案；同一类信号合并，避免刷屏；',
        '4. 提案只是草稿：不得直接改 data/skills 下已有技能，不得把提案当作已生效规则。',
      ].join('\n'),
    },
  });
}
