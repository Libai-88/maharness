/**
 * core/skills/hooks.ts —— 技能相关钩子与上下文注册
 * 从 index.ts 拆出：before_llm 预计算查询向量、before_tool 校验 allowed-tools、
 * context 注入 top-K 索引、persona 说明使用规则。
 */
import type { AgentHookCtx, PluginContext } from '../../kernel/plugin-api';
import type { SkillIndexer } from './indexer';
import type { SkillEntry } from './scan';

export interface SkillHookDeps {
  embedding: () => { embed(text: string): Promise<number[]> } | undefined;
  indexer: SkillIndexer;
  entryOf: (name: string, workspace?: string) => SkillEntry | undefined;
  activeSkills: Map<string, { name: string; at: number }>;
  activeKey: (tenantId: string | undefined, sessionId: string | undefined) => string;
  maxTokens: number;
}

function lastUserText(history: AgentHookCtx['history']): string {
  for (let i = history.length - 1; i >= 0; i--) {
    if (history[i].role === 'user') return String(history[i].content ?? '');
  }
  return '';
}

function registerBeforeLlm(ctx: PluginContext, deps: SkillHookDeps): void {
  ctx.on?.('agent.before_llm', async (event) => {
    const h = event.data as AgentHookCtx;
    const embedding = deps.embedding();
    if (!embedding || !Array.isArray(h.history)) return;
    const lastUser = lastUserText(h.history);
    if (!lastUser) return;
    const text = lastUser.slice(0, 500);
    const previous = h.scratchpad.skillsQuery as { text: string; vector: number[] } | undefined;
    if (previous?.text === text) return;
    await deps.indexer.ensureVectors(h.sandboxRoot);
    try {
      const vector = await embedding.embed(text);
      if (vector.length) h.scratchpad.skillsQuery = { text, vector };
    } catch {
      /* embedding 失败 → bigram 回退 */
    }
  });
}

function registerBeforeTool(ctx: PluginContext, deps: SkillHookDeps): void {
  ctx.on?.('agent.before_tool', (event) => {
    const h = event.data as {
      sessionId?: string;
      tenantId?: string;
      sandboxRoot?: string;
      tool?: { name?: string };
      blocked?: boolean;
      blockReason?: string;
    };
    const key = deps.activeKey(h.tenantId, h.sessionId);
    const active = deps.activeSkills.get(key);
    if (!active) return;
    if (Date.now() - active.at > 10 * 60_000) {
      deps.activeSkills.delete(key);
      return;
    }
    const allowed = deps.entryOf(active.name, h.sandboxRoot)?.allowedTools;
    if (!allowed?.length) return;
    const toolName = h.tool?.name ?? '';
    const loose = (value: string) => value.toLowerCase().replace(/[^a-z0-9\u4e00-\u9fa5]/g, '');
    const allowedLoose = new Set([...allowed, 'get_skill', 'get_skill_file'].map(loose));
    if (!toolName || allowed.includes(toolName) || allowedLoose.has(loose(toolName))) return;
    h.blocked = true;
    h.blockReason = `技能「${active.name}」声明 allowed-tools，未授权调用 ${toolName}（允许: ${allowed.join(', ')}）`;
  });
}

function registerIndexContext(ctx: PluginContext, deps: SkillHookDeps): void {
  ctx.register({
    kind: 'context',
    context: {
      id: 'skills-index',
      description: '按需注入的技能索引（相关性 top-K，仅名称与描述，正文零成本）',
      weight: 20,
      maxTokens: deps.maxTokens,
      contentFn({ history, scratchpad, sandboxRoot }) {
        const lastUser = lastUserText(history);
        if (!lastUser) return null;
        const content = deps.indexer.build(lastUser, (scratchpad.skillsQuery as { vector?: number[] } | undefined)?.vector, sandboxRoot);
        return content ? { content, source: 'skills' } : null;
      },
    },
  });
}

function registerPersona(ctx: PluginContext): void {
  ctx.register({
    kind: 'persona',
    persona: {
      id: 'skills-rules',
      name: '技能系统使用规则',
      description: '引导 LLM 按需读取技能指南',
      priority: 15,
      content: [
        '技能系统使用规则：',
        '1. 上方【可用技能】是按当前任务挑出的最相关技能；命中就 get_skill 读全文再动手，不要凭印象执行；',
        '2. 不确定还有什么技能时用 list_skills 查全量（含被更高优先级同名技能覆盖的情况）；',
        '3. 多文件技能包用 get_skill_file（agents/ references/ templates/ shared/ scripts/），大文档先带 grep 参数定位章节；',
        '4. 技能是知识包不是代码，读取后按其指导执行；技能声明的 allowed-tools 若存在，只用其中列出的工具；',
        '5. 用户要求沉淀经验/写技能时，先 get_skill("skill-authoring") 再写 data/skills/<name>/SKILL.md。',
      ].join('\n'),
    },
  });
}

export function registerSkillHooks(ctx: PluginContext, deps: SkillHookDeps): void {
  registerBeforeLlm(ctx, deps);
  registerBeforeTool(ctx, deps);
  registerIndexContext(ctx, deps);
  registerPersona(ctx);
}
