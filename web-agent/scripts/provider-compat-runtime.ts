/** Wave 6.3 实机兼容矩阵：默认目标清单、单工具分发与协议回放基线（protocol-replay）。 */
import { repairToolArgs } from '../core/chat/tool-args-normalize';
import { validateToolArguments } from '../kernel/validate';
import type { ToolCall, ToolDef } from '../kernel/types';
import { ALL_TOOL_DEFS, executeSimTool, type SimTrace } from './provider-compat-cases';
import { extractStreamCalls } from '../server/model-tool-capabilities';

export interface TargetSpec {
  id: string;
  model: string;
  protocol: string;
  channelLabel: string;
}

export const DEFAULT_TARGETS: TargetSpec[] = [
  { id: 'magpie-hy4.1-flash', model: 'workbuddy/hy4.1-flash', protocol: 'openai', channelLabel: '腾讯混元（workbuddy 渠道，用户指定）' },
  { id: 'magpie-glm-5.3-flash', model: 'auto/glm-5.3-flash', protocol: 'openai', channelLabel: '智谱 GLM（auto 渠道）' },
  { id: 'magpie-qwen4-max', model: 'auto/qwen4-max', protocol: 'openai', channelLabel: '阿里通义 Qwen（auto 渠道）' },
  { id: 'magpie-deepseek-v4.1-flash', model: 'auto/deepseek-v4.1-flash', protocol: 'openai', channelLabel: 'DeepSeek（auto 渠道）' },
  { id: 'magpie-kimi-k3.2-flash', model: 'auto/kimi-k3.2-flash', protocol: 'openai', channelLabel: '月之暗面 Kimi（auto 渠道）' },
  { id: 'magpie-minimax-m4', model: 'minimax-code/MiniMax-M4', protocol: 'openai', channelLabel: 'MiniMax（minimax-code 渠道）' },
  {
    id: 'magpie-hy4.1-flash-anthropic',
    model: 'workbuddy/hy4.1-flash',
    protocol: 'anthropic',
    channelLabel: 'Anthropic 原生 /v1/messages 协议目标（MAGPIE 代理，后段遇上游 token 吊销）',
  },
  {
    id: 'magpie-deepseek-anthropic',
    model: 'auto/deepseek-v4.1-flash',
    protocol: 'anthropic',
    channelLabel: 'Anthropic 原生协议目标②（DeepSeek 家族，auto 渠道，完整无中断）',
  },
  {
    id: 'magpie-glm-anthropic',
    model: 'auto/glm-5.3-flash',
    protocol: 'anthropic',
    channelLabel: 'Anthropic 原生协议目标③（GLM 家族，auto 渠道）',
  },
];

export function resolveTargets(): TargetSpec[] {
  let list = DEFAULT_TARGETS;
  if (process.env.COMPAT_TARGETS) {
    const wanted = process.env.COMPAT_TARGETS.split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    list = wanted.map((m) => ({ id: m.replace(/[^a-zA-Z0-9]+/g, '-'), model: m, protocol: 'openai', channelLabel: `自定义目标 ${m}` }));
  }
  if (process.env.COMPAT_ONLY_MODELS) {
    const ids = new Set(process.env.COMPAT_ONLY_MODELS.split(',').map((s) => s.trim()));
    list = list.filter((t) => ids.has(t.id));
  }
  return list;
}

export interface DispatchOutcome {
  ok: boolean;
  code?: string;
  payload: string;
  repaired: string[];
  args: Record<string, unknown>;
  kind: 'ok' | 'schema' | 'json' | 'other';
}

function toolByName(name: string, tools: ToolDef[]): ToolDef | undefined {
  return tools.find((d) => d.name === name);
}

export function dispatchToolCall(tc: ToolCall, tools: ToolDef[], state: SimTrace): DispatchOutcome {
  const tool = toolByName(tc.function.name, tools);
  const repaired = repairToolArgs(tc.function.arguments, tool?.parameters as Record<string, unknown> | undefined);
  const args = typeof repaired.args === 'object' && repaired.args !== null ? (repaired.args as Record<string, unknown>) : {};
  const base = { repaired: repaired.repaired, args };
  if (!tool) {
    return {
      ...base,
      ok: false,
      code: 'TOOL_NOT_FOUND',
      kind: 'other',
      payload: JSON.stringify({ ok: false, error: `工具 ${tc.function.name} 未下发` }),
    };
  }
  if (repaired.argsError) {
    return {
      ...base,
      ok: false,
      code: 'TOOL_ARGS_INVALID_JSON',
      kind: 'json',
      payload: JSON.stringify({ ok: false, error: repaired.argsError }),
    };
  }
  const issues = validateToolArguments(tool, args);
  if (issues.length) {
    return {
      ...base,
      ok: false,
      code: 'TOOL_ARGS_SCHEMA',
      kind: 'schema',
      payload: JSON.stringify({ ok: false, error: `参数不符合 schema：${JSON.stringify(issues).slice(0, 500)}` }),
    };
  }
  return { ...base, ok: true, kind: 'ok', payload: executeSimTool(tool.name, args, state) };
}

/** 协议回放基线（明确标 protocol-replay，不计入真实模型成功率）：驱动真实协议解析器。 */
async function runGeminiReplay(name: string, argsObj: Record<string, unknown>): Promise<boolean> {
  const { geminiStream } = await import('../core/chat/gemini-stream');
  const gPayload = `data: ${JSON.stringify({ candidates: [{ content: { role: 'model', parts: [{ functionCall: { name, args: argsObj } }] }, finishReason: 'STOP' }], usageMetadata: { promptTokenCount: 5, candidatesTokenCount: 7, totalTokenCount: 12 } })}`;
  const stream = new ReadableStream<Uint8Array>({
    start(c) {
      c.enqueue(new TextEncoder().encode(gPayload));
      c.close();
    },
  });
  const origFetch = globalThis.fetch;
  globalThis.fetch = (async () => new Response(stream, { status: 200, headers: { 'content-type': 'text/event-stream' } })) as typeof fetch;
  let gName = '';
  try {
    for await (const ch of geminiStream(
      'replay-gemini',
      'http://127.0.0.1:9',
      'replay-key',
      [{ role: 'user', content: 'replay' }],
      { model: 'gemini-replay' },
      5000,
      undefined as never,
    )) {
      if (ch.type === 'tool_call') gName = ch.toolCall.function.name;
    }
  } finally {
    globalThis.fetch = origFetch;
  }
  return gName === name;
}
export async function runProtocolReplayBaselines(sample: {
  name: string;
  arguments: string;
}): Promise<{ protocol: string; ok: boolean; detail: string }[]> {
  const argsObj = JSON.parse(sample.arguments || '{}') as Record<string, unknown>;
  const enc = new TextEncoder();
  const { OpenAiStreamParser } = await import('../core/chat/openai-stream-parser');
  const op = new OpenAiStreamParser({ providerId: 'replay-openai', estimateInputTokens: () => 1 });
  const sse = `data:  {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"r1","function":{"name":${JSON.stringify(sample.name)},"arguments":${JSON.stringify(sample.arguments)}}}]}}]}\r\n\r\ndata:[DONE]`;
  const openOut = [...op.push(enc.encode(sse.slice(0, 31))), ...op.push(enc.encode(sse.slice(31))), ...op.finish()];
  const openTc = openOut.find((c) => c.type === 'tool_call') as { toolCall: ToolCall } | undefined;

  const { createStreamState, reduceEvent, flushRemainingAnthropicTools } = await import('../core/chat/anthropic');
  const st = createStreamState();
  reduceEvent({ type: 'content_block_start', index: 0, content_block: { type: 'tool_use', id: 'r1', name: sample.name } }, st);
  reduceEvent({ type: 'content_block_delta', index: 0, delta: { type: 'input_json_delta', partial_json: sample.arguments } }, st);
  const antOut = flushRemainingAnthropicTools(st);

  const ndjson = `${JSON.stringify({ message: { role: 'assistant', tool_calls: [{ function: { name: sample.name, arguments: sample.arguments } }] }, done: true })}\n`;
  const ollCalls = extractStreamCalls(ndjson, 'ollama');
  const geminiOk = await runGeminiReplay(sample.name, argsObj);
  return [
    {
      protocol: 'OpenAI SSE 协议回放（CRLF/多空格/跨chunk）',
      ok: openTc?.toolCall.function.name === sample.name,
      detail: 'OpenAiStreamParser 重组一致',
    },
    {
      protocol: 'Anthropic Messages 事件归约回放',
      ok: antOut.length === 1 && antOut[0]?.type === 'tool_call',
      detail: 'reduceEvent + flushRemainingAnthropicTools 补发一致',
    },
    {
      protocol: 'Ollama /api/chat NDJSON 协议回放（本机未装 Ollama，回放替代并如实标注）',
      ok: ollCalls.length === 1 && ollCalls[0]?.name === sample.name,
      detail: 'Ollama 流式 NDJSON 解析重组一致',
    },
    { protocol: 'Gemini generateContent SSE 协议回放（末尾无换行）', ok: geminiOk, detail: 'geminiStream 协议归一一致' },
  ];
}

export function toolsForCase(names: readonly string[]): ToolDef[] {
  return ALL_TOOL_DEFS.filter((d) => names.includes(d.name)) as unknown as ToolDef[];
}
