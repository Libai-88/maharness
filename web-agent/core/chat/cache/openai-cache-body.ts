/**
 * core/chat/cache/openai-cache-body.ts —— 把缓存计划落到 OpenAI 兼容请求体。
 * 仅在显式传入 cachePlan 时添加字段；未传时保持旧请求形状（兼容旧测试与直连调用）。
 */
import type { ChatCachePlan } from '../../../kernel/plugin-api';

export function applyOpenAICacheBody(body: Record<string, unknown>, plan: ChatCachePlan | undefined): void {
  if (!plan || plan.disabledHints?.includes('all')) return;
  if (plan.promptCacheKey && plan.routingKey) body.prompt_cache_key = plan.routingKey;
  if (plan.retention === '24h') body.prompt_cache_retention = '24h';
  if (plan.gpt56Options) {
    body.prompt_cache_options = {
      ttl: plan.ttl === '12h' ? '12h' : '30m',
      ...(plan.gpt56Explicit ? { mode: 'explicit' } : {}),
    };
  }
}
