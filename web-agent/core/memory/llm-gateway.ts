import type { ProviderGateway } from './sdk';
import type { MemoryLlmComplete, MemoryLlmMessage } from './llm-extract';

type GatewayCallOptions = Parameters<ProviderGateway['call']>[2];
type GatewayProvider = ReturnType<ProviderGateway['providers']>[number];
type OptionKey = 'reasoningEffort' | 'responseFormat';

function providerHealthy(gateway: ProviderGateway, provider: GatewayProvider, now: number): boolean {
  const health = gateway.health?.(provider.id);
  if (!health) return true;
  if (health.authFailed) return false;
  if (health.circuitOpenedAt && (!health.circuitResetAt || health.circuitResetAt > now)) return false;
  return true;
}

/** 选择所有配置了默认模型的供应商：健康优先、原配置顺序兜底，保证任一供应商故障时可切换。 */
function pickProviders(gateway: ProviderGateway): GatewayProvider[] {
  const providers = gateway.providers().filter((item) => item.defaultModel && item.defaultModel.trim().length > 0);
  if (!providers.length) throw new Error('未配置可用的对话模型');
  const now = Date.now();
  const healthy = providers.filter((provider) => providerHealthy(gateway, provider, now));
  return [...healthy, ...providers.filter((provider) => !healthy.includes(provider))];
}

function supportsReasoning(provider: GatewayProvider, model: string): boolean {
  return provider.models?.some((cap) => cap.modelId === model && cap.reasoning === true) ?? false;
}

function callOptionsFor(provider: GatewayProvider, model: string, signal: AbortSignal, disabled: Set<OptionKey>): GatewayCallOptions {
  const options: GatewayCallOptions = { model, maxTokens: 1200, temperature: 0, signal };
  // 思考强度只对能力表明确声明 reasoning 的模型下发；非推理模型/旧网关不认识该字段时不主动发。
  if (supportsReasoning(provider, model) && !disabled.has('reasoningEffort')) options.reasoningEffort = 'none';
  if (provider.capabilities?.structuredOutput && !disabled.has('responseFormat')) {
    options.responseFormat = { type: 'json_object' };
  }
  return options;
}

function rejectsOption(error: unknown, key: OptionKey): boolean {
  const message = (error instanceof Error ? error.message : String(error)).toLowerCase();
  const rejected = /(unsupported|not supported|unknown|unrecognized|invalid|extra|not permitted|unprocessable|400|422)/.test(message);
  if (!rejected) return false;
  if (key === 'responseFormat') return /response[_ ]?format|json[_ ]?object|json[_ ]?mode|structured[_ ]?output/.test(message);
  return /reasoning|thinking|thought|budget_tokens/.test(message);
}

function rememberDisabled(disabled: Map<string, Set<OptionKey>>, route: string, key: OptionKey): void {
  let flags = disabled.get(route);
  if (!flags) {
    flags = new Set<OptionKey>();
    disabled.set(route, flags);
  }
  flags.add(key);
  while (disabled.size > 200) {
    const oldest = disabled.keys().next().value;
    if (oldest === undefined) break;
    disabled.delete(oldest);
  }
}

async function collectCompletion(
  gateway: ProviderGateway,
  provider: GatewayProvider,
  messages: MemoryLlmMessage[],
  options: { signal: AbortSignal },
  callOptions: GatewayCallOptions,
): Promise<string> {
  let content = '';
  for await (const chunk of gateway.call(
    provider,
    messages.map((message) => ({ role: message.role, content: message.content })),
    callOptions,
    'memory_extract',
  )) {
    if (options.signal.aborted) throw options.signal.reason ?? new DOMException('Aborted', 'AbortError');
    if (chunk.type === 'delta') content += chunk.text;
  }
  if (!content.trim()) throw new Error('模型返回了空内容');
  return content;
}

async function attemptProvider(
  gateway: ProviderGateway,
  provider: GatewayProvider,
  messages: MemoryLlmMessage[],
  options: { signal: AbortSignal },
  disabled: Map<string, Set<OptionKey>>,
): Promise<{ content: string; model: string }> {
  const model = provider.defaultModel;
  const route = `${provider.id}\u0000${model}`;
  const flags = disabled.get(route) ?? new Set<OptionKey>();
  for (let attempt = 0; attempt < 3; attempt++) {
    if (options.signal.aborted) throw options.signal.reason ?? new DOMException('Aborted', 'AbortError');
    const callOptions = callOptionsFor(provider, model, options.signal, flags);
    try {
      const content = await collectCompletion(gateway, provider, messages, options, callOptions);
      return { content, model };
    } catch (error) {
      if (options.signal.aborted) throw error;
      const rejected: OptionKey | undefined =
        callOptions.responseFormat && rejectsOption(error, 'responseFormat')
          ? 'responseFormat'
          : callOptions.reasoningEffort && rejectsOption(error, 'reasoningEffort')
            ? 'reasoningEffort'
            : undefined;
      if (!rejected) throw error;
      rememberDisabled(disabled, route, rejected);
      flags.add(rejected);
    }
  }
  throw new Error('模型适配重试次数用尽');
}

/** 把内核 ProviderGateway 适配为记忆抽取可注入的完成器（使用独立 purpose `memory_extract` 记账）。
 *  全供应商适配：优先健康供应商、按需剥离被拒绝的思考/结构化输出字段、失败后自动切换下一供应商。 */
export function createGatewayMemoryLlm(getGateway: () => ProviderGateway | undefined): MemoryLlmComplete {
  const disabled = new Map<string, Set<OptionKey>>();
  return async (messages, options) => {
    const gateway = getGateway();
    if (!gateway) throw new Error('模型网关尚未就绪');
    const providers = pickProviders(gateway);
    let lastError: unknown;
    for (const provider of providers) {
      if (options.signal.aborted) throw options.signal.reason ?? new DOMException('Aborted', 'AbortError');
      try {
        return await attemptProvider(gateway, provider, messages, options, disabled);
      } catch (error) {
        if (options.signal.aborted) throw error;
        lastError = error;
      }
    }
    const detail = lastError instanceof Error ? lastError.message : String(lastError ?? '');
    throw new Error(providers.length > 1 ? `所有已配置模型均不可用：${detail}` : detail);
  };
}
