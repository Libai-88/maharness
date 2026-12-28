import { callEmbedding } from './sdk';
import type { EmbeddingService } from './embedding-service';
import type { MemoryEmbeddingConfig } from './embedding-types';

function parseVector(json: unknown): number[] {
  if (!json || typeof json !== 'object') return [];
  const raw = json as Record<string, unknown>;
  const data = Array.isArray(raw.data) ? raw.data[0] : undefined;
  const fromData = data && typeof data === 'object' ? (data as { embedding?: unknown }).embedding : undefined;
  const candidate = fromData ?? raw.embedding ?? (Array.isArray(raw.embeddings) ? raw.embeddings[0] : undefined);
  if (!Array.isArray(candidate)) return [];
  return candidate.filter((n): n is number => typeof n === 'number' && Number.isFinite(n));
}

function checkDimensions(vector: number[], expected: number): number[] {
  if (!vector.length) throw new Error('Embedding 返回空向量');
  if (expected > 0 && vector.length !== expected) {
    throw new Error(`Embedding 维度不匹配：期望 ${expected}，实际 ${vector.length}`);
  }
  return vector;
}

/** OpenAI 兼容 /embeddings 客户端（本地 Ollama / llama.cpp / vLLM 等均可直连，不要求 API Key）。 */
export function createEmbeddingClient(
  config: MemoryEmbeddingConfig,
  env: NodeJS.ProcessEnv = process.env,
  fetchImpl: typeof fetch = fetch,
  apiKeyOverride?: string,
): EmbeddingService {
  const apiKey = apiKeyOverride !== undefined ? apiKeyOverride : config.apiKeyEnv ? env[config.apiKeyEnv] : undefined;
  const url = `${config.baseUrl.replace(/\/+$/, '')}/embeddings`;
  const embed = async (text: string): Promise<number[]> =>
    callEmbedding(config.model, text, async (signal) => {
      const timeout = AbortSignal.timeout(config.timeoutMs);
      const res = await fetchImpl(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(apiKey ? { Authorization: `Bearer ${apiKey}` } : {}),
        },
        body: JSON.stringify({ model: config.model, input: text }),
        signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      });
      if (!res.ok) {
        const detail = (await res.text().catch(() => '')).replace(/\s+/g, ' ').slice(0, 120);
        throw new Error(`Embedding 请求失败 HTTP ${res.status}${detail ? `: ${detail}` : ''}`);
      }
      let json: unknown;
      try {
        json = await res.json();
      } catch {
        throw new Error('Embedding 响应不是合法 JSON');
      }
      return checkDimensions(parseVector(json), config.dimensions);
    });
  return { model: config.model, embed };
}
