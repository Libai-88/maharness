import type { ProviderGateway } from './sdk';
import type { MemoryLlmComplete, MemoryLlmMessage } from './llm-extract';

type GatewayCallOptions = Parameters<ProviderGateway['call']>[2];
type GatewayProvider = ReturnType<ProviderGateway['providers']>[number];

/** 选择本机已配置的默认对话模型；优先带默认模型的供应商，未配置时由调用方降级规则抽取。 */
function pickProvider(gateway: ProviderGateway): GatewayProvider {
  const providers = gateway.providers();
  const provider = providers.find((item) => item.defaultModel && item.defaultModel.trim().length > 0);
  if (!provider) throw new Error('未配置可用的对话模型');
  return provider;
}

function callOptionsFor(provider: GatewayProvider, model: string, signal: AbortSignal): GatewayCallOptions {
  return {
    model,
    maxTokens: 1200,
    temperature: 0,
    reasoningEffort: 'none',
    signal,
    ...(provider.capabilities?.structuredOutput ? { responseFormat: { type: 'json_object' as const } } : {}),
  };
}

async function collectCompletion(
  gateway: ProviderGateway,
  provider: GatewayProvider,
  messages: MemoryLlmMessage[],
  options: { signal: AbortSignal; timeoutMs: number },
  model: string,
): Promise<{ content: string; model: string }> {
  let content = '';
  for await (const chunk of gateway.call(
    provider,
    messages.map((message) => ({ role: message.role, content: message.content })),
    callOptionsFor(provider, model, options.signal),
    'memory_extract',
  )) {
    if (chunk.type === 'delta') content += chunk.text;
    if (chunk.type === 'done' && !content.trim()) throw new Error('模型返回了空内容');
  }
  if (!content.trim()) throw new Error('模型返回了空内容');
  return { content, model };
}

/** 把内核 ProviderGateway 适配为记忆抽取可注入的完成器（使用独立 purpose `memory_extract` 记账）。 */
export function createGatewayMemoryLlm(getGateway: () => ProviderGateway | undefined): MemoryLlmComplete {
  return async (messages, options) => {
    const gateway = getGateway();
    if (!gateway) throw new Error('模型网关尚未就绪');
    const provider = pickProvider(gateway);
    return collectCompletion(gateway, provider, messages, options, provider.defaultModel);
  };
}
