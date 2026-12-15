import type { PluginContext, ToolDef } from '../../kernel/plugin-api';
import type { ProposalRepo } from './proposals';

export function registerProposeTool(ctx: PluginContext, repo: ProposalRepo): void {
  ctx.register({ kind: 'tool', tool: proposeToolDef(repo) });
}

function proposeToolDef(repo: ProposalRepo): ToolDef {
  return {
    version: '2.0.0',
    permissions: ['workspace.read', 'workspace.write'],
    name: 'propose_skill',
    risk: 'low',
    costHint: 'low',
    sideEffect: 'write',
    limits: '只写 data/skill-proposals/，采纳由用户在界面确认',
    output: '{id, name, status}',
    outputSchema: {
      type: 'object',
      required: ['id', 'name', 'status'],
      properties: { id: { type: 'string' }, name: { type: 'string' }, status: { type: 'string' } },
    },
    description:
      '产出一份「可复用技能」提案草稿（等用户采纳）。当用户表示"以后都这样做/把这个流程固化"时使用；正文按「何时使用 / 步骤 / 禁止事项」组织。',
    parameters: {
      type: 'object',
      properties: {
        name: { type: 'string', description: '技能名（小写短横线，如 weekly-report-flow）' },
        description: { type: 'string', description: '一句话描述（索引会展示给未来的自己）' },
        body: { type: 'string', description: 'SKILL.md 正文（Markdown）' },
        reason: { type: 'string', description: '为什么要固化（用户强调过什么 / 哪个环节易错）' },
      },
      required: ['name', 'description', 'body'],
    },
    async handler(args: { name?: string; description?: string; body?: string; reason?: string }, tctx: { tenantId?: string }) {
      const name = String(args.name ?? '')
        .trim()
        .replace(/[^\w.\u4e00-\u9fa5-]/g, '')
        .slice(0, 60);
      if (!name) return { ok: false, error: 'name 不合法（用小写短横线或中文）' };
      const proposal = repo.upsert({
        signals: ['模型主动提议'],
        name,
        description: String(args.description ?? '').slice(0, 300),
        reason: String(args.reason ?? '模型判断值得复用').slice(0, 300),
        body: String(args.body ?? ''),
        question: String(args.reason ?? ''),
        tenantId: tctx?.tenantId ?? 'default',
      });
      return proposal
        ? { ok: true, data: { id: proposal.id, name: proposal.name, status: proposal.status } }
        : { ok: false, error: '待确认提案已达上限（12 条），请先到技能页处理' };
    },
  };
}
