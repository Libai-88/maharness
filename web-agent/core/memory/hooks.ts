import { isUserMessage } from './sdk';
import type { PluginContext } from '../../kernel/plugin-api';
import type { AgentHookCtx } from '../chat/agent';
import { isFactActive } from './schema';
import type { MemoryGovernanceService } from './governance';
import type { MemoryRuntime } from './runtime';
import { memoryScore } from './scoring';

const LESSON_COUNT = 3;

export function registerMemoryHooks(ctx: PluginContext, runtime: MemoryRuntime, governance?: MemoryGovernanceService): void {
  registerLessonHook(ctx, runtime);
  registerQueryVectorHook(ctx, runtime);
  registerContextProvider(ctx, runtime);
  registerFailureHook(ctx, runtime);
  registerMemoryPersona(ctx);
  if (governance) registerExtractionHook(ctx, governance);
}

function registerExtractionHook(ctx: PluginContext, governance: MemoryGovernanceService): void {
  ctx.on('agent.after_llm', (e) => {
    const h = e.data as AgentHookCtx;
    if (!h || !Array.isArray(h.history)) return;
    const messages = h.history as unknown as { role?: string; content?: string; id?: string; context?: { source?: string } }[];
    void governance
      .extractFromHook(h.tenantId ?? 'default', messages, {
        ...(h.sessionId ? { sessionId: h.sessionId } : {}),
        ...(h.runId ? { runId: h.runId } : {}),
      })
      .catch(() => {
        /* 自动抽取失败不影响本轮对话 */
      });
  });
}

function registerLessonHook(ctx: PluginContext, runtime: MemoryRuntime): void {
  ctx.on('agent.before_llm', (e) => {
    if (!ctx.config.get<boolean>('memory.automaticLessons', false)) return;
    const h = e.data as AgentHookCtx;
    if (!h || !Array.isArray(h.history) || h.scratchpad.memoryInjected) return;
    const tenantId = h.tenantId ?? 'default';
    const hasLesson = h.history.some((m) => m.role === 'user' && String(m.content ?? '').startsWith('【失败教训】'));
    if (hasLesson) return;
    const lessons = runtime.facts
      .filter((f) => f.tenantId === tenantId && isFactActive(f) && f.text.startsWith('【自动】'))
      .slice(-LESSON_COUNT)
      .reverse();
    if (lessons.length === 0) return;
    h.history.push({
      role: 'user',
      content: `【失败教训】（来自之前会话，避免重复犯错）\n${lessons.map((f) => `- ${f.text}`).join('\n')}`,
    });
    h.scratchpad.memoryInjected = true;
  });
}

function registerQueryVectorHook(ctx: PluginContext, runtime: MemoryRuntime): void {
  ctx.on('agent.before_llm', async (e) => {
    const h = e.data as AgentHookCtx;
    if (!runtime.embedding(h.tenantId ?? 'default') || !Array.isArray(h.history)) return;
    const lastUser = [...h.history].reverse().find((m) => m.role === 'user' && m.content && !String(m.content).startsWith('【'));
    if (!lastUser?.content) return;
    const task = String(lastUser.content).slice(0, 500);
    const previous = h.scratchpad.memoryQuery as { text: string; vector: number[] } | undefined;
    if (previous?.text === task) return;
    const vector = await runtime.embedText(h.tenantId ?? 'default', task);
    if (vector?.length) h.scratchpad.memoryQuery = { text: task, vector };
  });
}

function registerContextProvider(ctx: PluginContext, runtime: MemoryRuntime): void {
  ctx.register({
    kind: 'context',
    context: {
      id: 'memory-recall',
      description: '注入核心记忆块（常驻）+ 按任务检索相关长期记忆（embeddings 优先，bigram 回退）',
      weight: 10,
      maxTokens: 1_500,
      contentFn({ history, scratchpad, tenantId }) {
        const scope = tenantId ?? 'default';
        const hasMemory = history.some((m) => m.context?.source === 'memory' || m.context?.source === 'memory-recall');
        const hasBlocks = history.some((m) => m.context?.source === 'memory-blocks');
        if (hasMemory || hasBlocks) return null;
        const parts: string[] = [];
        const blockEntries = Object.entries(runtime.blocks)
          .filter(([key]) => key.startsWith(`${scope}\0`))
          .map(([key, block]) => [key.slice(scope.length + 1), block] as const);
        if (blockEntries.length > 0) {
          parts.push(
            `【核心记忆块】（来源：工作区保存的记忆，仅供参考）\n${blockEntries.map(([name, b]) => `- ${name}: ${b.content}`).join('\n')}`,
          );
        }
        const lastUser = [...history].reverse().find(isUserMessage);
        if (lastUser?.content) {
          const task = lastUser.content.slice(0, 80);
          const queryVector = (scratchpad.memoryQuery as { vector?: number[] } | undefined)?.vector;
          const hits = runtime.facts
            .filter((f) => f.tenantId === scope && isFactActive(f) && !f.text.startsWith('【自动】'))
            .map((fact) => ({ fact, score: memoryScore(task, fact, queryVector, runtime.vectors[fact.id]) }))
            .filter((item) => item.score > 0)
            .sort((a, b) => b.score - a.score)
            .slice(0, 5)
            .map((item) => item.fact);
          if (hits.length > 0) {
            parts.push(`【长期记忆】（与当前任务相关，供参考）\n${hits.map((f) => `- [${f.id}] ${f.text}`).join('\n')}`);
          }
        }
        return parts.length ? { content: parts.join('\n\n'), source: 'memory' } : null;
      },
    },
  });
}

function registerFailureHook(ctx: PluginContext, runtime: MemoryRuntime): void {
  ctx.on('agent.after_tool', (e) => {
    if (!ctx.config.get<boolean>('memory.automaticLessons', false)) return;
    const d = e.data as AgentHookCtx & { tool?: { name: string }; result?: { ok?: boolean; error?: string; governed?: boolean } };
    const result = d.result;
    if (!result || result.ok !== false || !result.error) return;
    if (result.governed === true || String(result.error).includes('用户拒绝')) return;
    const err = String(result.error).replace(/\s+/g, ' ').slice(0, 120);
    const dedupKey = `【自动】工具失败教训: ${d.tool?.name ?? '?'}`;
    const now = Date.now();
    if (runtime.facts.some((f) => f.text.startsWith(dedupKey) && now - f.ts < 3600_000)) return;
    void runtime.remember(`${dedupKey} ${err}`);
  });
}

function registerMemoryPersona(ctx: PluginContext): void {
  ctx.register({
    kind: 'persona',
    persona: {
      id: 'memory-rules',
      name: '长期记忆使用规则',
      description: '约束 LLM 正确使用长期记忆',
      priority: 8,
      content: [
        '长期记忆规则：',
        '重要事实用 remember_fact；需要跨会话常驻的偏好或项目约束用 set_memory_block。',
        '涉及先前信息时先 recall_facts；记忆失实先撤回或删除；不要记忆密码、密钥等敏感信息。',
      ].join('\n'),
    },
  });
}
