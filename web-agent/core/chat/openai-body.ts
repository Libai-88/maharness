/**
 * OpenAI 兼容请求体：按模型能力收敛参数，避免把不支持的工具/温度/字段硬塞给模型。
 * 单独成文件，避免继续膨胀 core/chat/provider.ts（复杂度基线按文件守）。
 */
import type { ChatOptions, LLMMessage, ModelCapability, ResponseFormat, ToolDef } from '../../kernel/plugin-api';
import { sortedTools } from './cache/prefix';
import { applyOpenAICacheBody } from './cache/openai-cache-body';

function replayToolCall(call: NonNullable<LLMMessage['tool_calls']>[number]) {
  try {
    JSON.parse(call.function.arguments);
    return call;
  } catch {
    // Keep the call ID paired with its result when the provider rejects malformed arguments in history.
    return { ...call, function: { ...call.function, arguments: '{}' } };
  }
}

/** Only protocol fields cross the provider boundary; context metadata stays local. */
export function serializeMessages(messages: LLMMessage[]): unknown[] {
  return messages.map((m) => {
    const out: Record<string, unknown> = {
      role: m.role,
      content: !m.images?.length
        ? m.content
        : [
            ...(m.content ? [{ type: 'text', text: m.content }] : []),
            ...m.images.map((url) => ({ type: 'image_url', image_url: { url } })),
          ],
    };
    if (m.tool_calls?.length) out.tool_calls = m.tool_calls.map(replayToolCall);
    if (m.tool_call_id) out.tool_call_id = m.tool_call_id;
    return out;
  });
}

export function openAIResponseFormat(format?: ResponseFormat): Record<string, unknown> | undefined {
  if (!format) return undefined;
  if (format.type === 'json_object') return { type: 'json_object' };
  return {
    type: 'json_schema',
    json_schema: {
      name: format.name,
      schema: format.schema,
      strict: format.strict ?? true,
    },
  };
}

export function openAIRequestBody(messages: LLMMessage[], opts: ChatOptions, cap: ModelCapability): Record<string, unknown> {
  // o1/o3/o4/gpt-5 类推理模型走 max_completion_tokens，且不接受自定义 temperature。
  const modernReasoning = cap.reasoning && /^(o[134]|gpt-5)/i.test(opts.model);
  const body: Record<string, unknown> = {
    model: opts.model,
    messages: serializeMessages(messages),
    stream: true,
    stream_options: { include_usage: true },
  };
  applyOpenAICacheBody(body, opts.cachePlan);
  if (!cap.reasoning) body.temperature = opts.temperature ?? 0.7;
  if (opts.maxTokens) body[modernReasoning ? 'max_completion_tokens' : 'max_tokens'] = opts.maxTokens;
  if (opts.reasoningEffort) body.reasoning_effort = opts.reasoningEffort;
  if (opts.tools?.length && cap.tools !== false) {
    body.tools = sortedTools(opts.tools).map((t: ToolDef) => ({
      type: 'function',
      function: { name: t.name, description: t.description, parameters: t.parameters },
    }));
    if (opts.toolChoice === 'none') body.tool_choice = 'none';
  }
  const responseFormat = openAIResponseFormat(opts.responseFormat);
  if (responseFormat) body.response_format = responseFormat;
  return body;
}
