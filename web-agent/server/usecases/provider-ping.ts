/**
 * server/usecases/provider-ping.ts —— 连接测试的探测请求与结果归类
 * 从 provider-support 拆出，避免共用件导出面过宽。
 */
import { observeModelRequest, type ModelCallScope } from '../../kernel/model-call';
import { isAuthError, LLMHttpError, noteProviderFailure, noteProviderSuccess } from '../host/adapters/chat';
import { fetchWithPublicRedirects } from '../http/security';
import { UsecaseError } from './error';
import { buildPing, type ProviderProtocol } from './provider-support';

export interface PingDeps {
  store: { getProvider: (id: string) => { apiKey: string } | undefined };
  modelScope?: () => ModelCallScope;
}

interface ProbePayload {
  usage?: { prompt_tokens?: number; completion_tokens?: number; input_tokens?: number; output_tokens?: number };
  usageMetadata?: { promptTokenCount?: number; candidatesTokenCount?: number };
  model?: string;
  modelVersion?: string;
}

async function fetchProbe(url: string, init: RequestInit & { signal: AbortSignal }, signal?: AbortSignal): Promise<Response> {
  return fetchWithPublicRedirects(url, { ...init, signal: signal ? AbortSignal.any([signal, init.signal]) : init.signal });
}

async function readProbePayload(value: Response): Promise<ProbePayload> {
  return (await value
    .clone()
    .json()
    .catch(() => ({}))) as ProbePayload;
}

export interface PingTarget {
  base: string;
  useKey: string | undefined;
  model: string;
  providerId: string | undefined;
}

export function resolvePingTarget(deps: PingDeps, body: Record<string, unknown>): PingTarget {
  const { store } = deps;
  const { baseUrl, apiKey, model, providerId } = body as Record<string, string | undefined>;
  let useKey = apiKey;
  if (!useKey && providerId) useKey = store.getProvider(String(providerId))?.apiKey;
  if (!baseUrl?.trim() || !model?.trim()) throw new UsecaseError(400, '地址 / 模型 均为必填');
  if (!useKey?.trim() && String(body.protocol ?? '') !== 'ollama') throw new UsecaseError(400, 'Key 为必填');
  return {
    base: String(baseUrl).trim().replace(/\/+$/, ''),
    useKey,
    model: String(model),
    providerId: providerId ? String(providerId) : undefined,
  };
}

export type PingResult =
  | { ok: false; latencyMs: number; error: string; authFailed: boolean }
  | { ok: true; latencyMs: number; protocol: ProviderProtocol; message: string };

export async function runProviderPing(deps: PingDeps, target: PingTarget, protocol: ProviderProtocol): Promise<PingResult> {
  const { base, useKey, model, providerId: pid } = target;
  const started = Date.now();
  try {
    const [pingUrl, pingInit] = buildPing(base, protocol, String(useKey ?? ''), model);
    const r = await observeModelRequest(
      String(pid ?? 'draft'),
      model,
      1,
      async (signal) => {
        const value = await fetchProbe(pingUrl, pingInit, signal);
        const parsed = await readProbePayload(value);
        return {
          value,
          input: parsed.usage?.prompt_tokens ?? parsed.usageMetadata?.promptTokenCount,
          output: parsed.usage?.completion_tokens ?? parsed.usageMetadata?.candidatesTokenCount,
          actualModel: parsed.model ?? parsed.modelVersion,
        };
      },
      deps.modelScope?.(),
    );
    const latencyMs = Date.now() - started;
    if (!r.ok) {
      // H5：不回显远端 body（内网探针/错误页可能泄露内部信息）——只给状态码
      const error = `HTTP ${r.status}`;
      if (pid) noteProviderFailure(pid, new LLMHttpError(r.status, error));
      return { ok: false, latencyMs, error, authFailed: isAuthError(error) };
    }
    await r.body?.cancel().catch(() => {
      /* 忽略 */
    });
    if (pid) noteProviderSuccess(pid);
    return { ok: true, latencyMs, protocol, message: `连接成功（${latencyMs}ms）——密钥有效，provider 已恢复健康` };
  } catch (err) {
    const error = err instanceof Error ? err.message : String(err);
    if (pid) noteProviderFailure(pid, error);
    return { ok: false, latencyMs: Date.now() - started, error, authFailed: isAuthError(error) };
  }
}
