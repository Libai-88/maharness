/**
 * L1 答案缓存的隔离键与作用域。
 *
 * 这里只做纯计算：缓存是否命中仍由 kernel/cache 决定。
 * 关键约束：
 *  - promptKey 必须覆盖会影响答案的稳定上下文（人设、规则、工作区、工具面）；
 *  - 运行时钟只按“日期”参与，避免每秒变化的系统消息让缓存永久失效；
 *  - 工具观察或非运行时系统注入过的答案，只能在本会话复用。
 */
import { createHash } from 'node:crypto';
import type { LLMMessage, ProviderDef, RunOptions, ToolDef } from '../../kernel/plugin-api';
import { ephemeralMessagesFor } from './agent-model-plan';

export interface AnswerCacheKeyInput {
  q: string;
  provider: Pick<ProviderDef, 'id'>;
  model: string;
  systemPrompt: string;
  opts: RunOptions;
  history: LLMMessage[];
  activeTools?: readonly string[];
  cacheScope: string;
  now?: number;
}

export interface AnswerCacheKey {
  promptKey: string;
  scope?: string;
}

const RUN_FACT_SOURCES = new Set(['runtime-clock', 'runtime-authorization']);

function contextFingerprint(messages: LLMMessage[] | undefined): string {
  return (messages ?? [])
    .filter((message) => !RUN_FACT_SOURCES.has(message.context?.source ?? ''))
    .map((message) => `${message.context?.source ?? message.role}\0${message.content ?? ''}`)
    .join('\n');
}

function toolFingerprint(tools: ToolDef[] | undefined): string {
  return (tools ?? [])
    .map((tool) => tool.name)
    .sort()
    .join(',');
}

/** 计算 L1 的隔离键；scope 缺失表示全局纯问答，存在则表示只在本会话可见。 */
export function answerCacheKey(input: AnswerCacheKeyInput): AnswerCacheKey {
  const now = input.now ?? Date.now();
  // 运行时钟每天翻转一次；精确到秒会让所有带时钟的 run 永远无法复用。
  const day = new Date(now).toLocaleDateString('en-CA');
  const workspace = input.opts.authorization?.workspace ?? input.opts.sandboxRoot ?? '';
  // 尾部 ephemeral 里的激活人设等会改变答案；时钟等运行时事实仍按 RUN_FACT_SOURCES 排除。
  const ephemeral = contextFingerprint(
    ephemeralMessagesFor(input.opts, 0, input.history, input.activeTools ?? input.opts.tools?.map((tool) => tool.name) ?? []),
  );
  const promptKey = createHash('sha256')
    .update(
      [
        input.provider.id,
        input.model,
        input.systemPrompt,
        workspace,
        day,
        toolFingerprint(input.opts.tools),
        contextFingerprint(input.opts.contextMessages),
        ephemeral,
      ].join('\0'),
    )
    .digest('hex')
    .slice(0, 16);
  const hasToolHistory = input.history.some((message) => message.role === 'tool');
  const hasInjectedSystem = input.history.some(
    (message, index) => index > 0 && message.role === 'system' && !RUN_FACT_SOURCES.has(message.context?.source ?? ''),
  );
  const scoped = hasToolHistory || hasInjectedSystem || input.q.length > 2_000;
  return { promptKey, ...(scoped ? { scope: input.cacheScope } : {}) };
}
