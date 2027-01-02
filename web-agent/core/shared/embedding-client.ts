/**
 * core/shared/embedding-client.ts —— 供应商中立的 Embedding 传输适配器。
 *
 * 默认按 OpenAI 兼容 `/embeddings` 请求；当端点返回 404/405/415 时按 URL 特征依次探测
 * OpenAI / Azure OpenAI / Ollama（/api/embed、/api/embeddings）/ Gemini（:embedContent）/
 * Cohere（/v2/embed、/v1/embed），成功后记住该方言，后续请求不再重复探测。
 * 支持 OpenAI 数组、OpenAI base64 浮点、Ollama 双字段、Gemini values、Cohere float 响应。
 */
export interface EmbeddingEndpointConfig {
  baseUrl: string;
  model: string;
  apiKey?: string;
  timeoutMs?: number;
  dimensions?: number;
}

export interface SharedEmbeddingService {
  model: string;
  embed(text: string, signal?: AbortSignal): Promise<number[]>;
}

export type EmbeddingDialect = 'openai' | 'azure' | 'ollama' | 'ollama-legacy' | 'gemini' | 'cohere-v2' | 'cohere-v1';

interface EmbedCandidate {
  dialect: EmbeddingDialect;
  url: string;
  headers: Record<string, string>;
  body: Record<string, unknown>;
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined;
}

function parseBase(baseUrl: string): URL | undefined {
  try {
    return new URL(baseUrl);
  } catch {
    return undefined;
  }
}

function appendPath(url: URL, suffix: string): string {
  const path = url.pathname.replace(/\/+$/, '');
  url.pathname = path.endsWith(suffix) ? path : `${path}${suffix}`;
  return url.toString();
}

function openAiUrl(baseUrl: string, azure: boolean, model: string): string {
  const url = parseBase(baseUrl);
  if (!url) return `${baseUrl.replace(/\/+$/, '')}/embeddings`;
  if (azure && /\.openai\.azure\.com$/i.test(url.hostname) && !url.pathname.includes('/openai/deployments/')) {
    const basePath = url.pathname.replace(/\/+$/, '');
    url.pathname = `${basePath}/openai/deployments/${encodeURIComponent(model)}/embeddings`;
  } else {
    appendPath(url, '/embeddings');
  }
  if (azure && !url.searchParams.has('api-version')) url.searchParams.set('api-version', '2024-02-01');
  return url.toString();
}

function ollamaRootPath(baseUrl: string): string {
  const url = parseBase(baseUrl);
  let path = url?.pathname.replace(/\/+$/, '') ?? '';
  if (/\/v1$/i.test(path)) path = path.slice(0, -3);
  if (!/\/api$/i.test(path)) path = `${path}/api`;
  return path || '/api';
}

function pathAt(baseUrl: string, pathname: string): string {
  const url = parseBase(baseUrl);
  if (!url) return `${baseUrl.replace(/\/+$/, '')}${pathname}`;
  url.pathname = pathname;
  url.search = '';
  return url.toString();
}

function geminiUrl(baseUrl: string, model: string): string {
  const url = parseBase(baseUrl);
  if (!url) return `${baseUrl.replace(/\/+$/, '')}/v1beta/models/${encodeURIComponent(model)}:embedContent`;
  let path = url.pathname.replace(/\/+$/, '').replace(/\/openai$/i, '');
  if (!/\/v\d+(?:alpha|beta)?\d*$/i.test(path)) path = `${path}/v1beta`.replace(/\/+/g, '/');
  url.pathname = `${path}/models/${encodeURIComponent(model)}:embedContent`;
  return url.toString();
}

function cohereUrl(baseUrl: string, version: 'v2' | 'v1'): string {
  const url = parseBase(baseUrl);
  if (!url) return `${baseUrl.replace(/\/+$/, '')}/${version === 'v2' ? 'v2/embed' : 'v1/embed'}`;
  const path = url.pathname.replace(/\/+$/, '');
  if (/\/embed$/i.test(path)) return url.toString();
  if (/\/v2$/i.test(path)) {
    url.pathname = version === 'v2' ? `${path}/embed` : '/v1/embed';
  } else if (/\/v1$/i.test(path)) {
    url.pathname = version === 'v2' ? '/v2/embed' : `${path}/embed`;
  } else {
    url.pathname = version === 'v2' ? `${path}/v2/embed` : `${path}/v1/embed`;
  }
  return url.toString();
}

function hintDialects(baseUrl: string): EmbeddingDialect[] {
  const url = parseBase(baseUrl);
  const host = url?.hostname.toLowerCase() ?? '';
  const path = (url?.pathname ?? '').toLowerCase();
  const hinted: EmbeddingDialect[] = [];
  const azure = ['.openai.azure.com'].some((suffix) => host.endsWith(suffix)) || path.includes('/openai/deployments/');
  if (azure) hinted.push('azure');
  const gemini = host.includes('generativelanguage.googleapis.com') || /\/v1beta\d*(?:\/|$)/.test(path);
  if (gemini) hinted.push('gemini');
  const cohere = ['cohere.ai', 'cohere.com'].some((suffix) => host.endsWith(suffix)) || /\/v2(?:\/embed)?$/.test(path);
  if (cohere) hinted.push('cohere-v2', 'cohere-v1');
  const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(host);
  const ollama = /\/api\/?$/.test(path) || (loopback && url?.port === '11434');
  if (ollama) hinted.push('ollama', 'ollama-legacy');
  const all: EmbeddingDialect[] = ['openai', 'ollama', 'ollama-legacy', 'gemini', 'cohere-v2'];
  return [...new Set([...hinted, ...all])];
}

function buildCandidate(dialect: EmbeddingDialect, config: EmbeddingEndpointConfig, text: string): EmbedCandidate {
  const key = config.apiKey;
  const auth: Record<string, string> = key ? { Authorization: `Bearer ${key}` } : {};
  const headers: Record<string, string> = { 'Content-Type': 'application/json', ...auth };
  if (dialect === 'openai') {
    return { dialect, url: openAiUrl(config.baseUrl, false, config.model), headers, body: { model: config.model, input: text } };
  }
  if (dialect === 'azure') {
    return {
      dialect,
      url: openAiUrl(config.baseUrl, true, config.model),
      headers: key ? { 'Content-Type': 'application/json', 'api-key': key } : headers,
      body: { model: config.model, input: text },
    };
  }
  if (dialect === 'ollama' || dialect === 'ollama-legacy') {
    const suffix = dialect === 'ollama' ? '/embed' : '/embeddings';
    const body = dialect === 'ollama' ? { model: config.model, input: text } : { model: config.model, prompt: text };
    return { dialect, url: pathAt(config.baseUrl, `${ollamaRootPath(config.baseUrl)}${suffix}`), headers, body };
  }
  if (dialect === 'gemini') {
    return {
      dialect,
      url: geminiUrl(config.baseUrl, config.model),
      headers: key ? { 'Content-Type': 'application/json', 'x-goog-api-key': key } : headers,
      body: { model: `models/${config.model}`, content: { parts: [{ text }] } },
    };
  }
  if (dialect === 'cohere-v2') {
    return {
      dialect,
      url: cohereUrl(config.baseUrl, 'v2'),
      headers,
      body: { model: config.model, texts: [text], input_type: 'search_document', embedding_types: ['float'] },
    };
  }
  return {
    dialect,
    url: cohereUrl(config.baseUrl, 'v1'),
    headers,
    body: { model: config.model, texts: [text], input_type: 'search_document' },
  };
}

function decodeFloatArray(value: unknown): number[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const nums = value.filter((n): n is number => typeof n === 'number' && Number.isFinite(n));
  return nums.length ? nums : undefined;
}

function decodeBase64Vector(text: string): number[] | undefined {
  const normalized = text.trim();
  if (!normalized || normalized.length % 4 !== 0) return undefined;
  const buffer = Buffer.from(normalized, 'base64');
  if (!buffer.length || buffer.length % 4 !== 0) return undefined;
  const out: number[] = [];
  for (let i = 0; i < buffer.length; i += 4) out.push(buffer.readFloatLE(i));
  return out.every(Number.isFinite) ? out : undefined;
}

function embeddingCandidate(json: unknown): unknown {
  const raw = asRecord(json);
  if (!raw) return undefined;
  if (Array.isArray(raw.data)) {
    const first = asRecord(raw.data[0]);
    if (first) return first.embedding ?? first.values;
  }
  const embedding = asRecord(raw.embedding);
  if (embedding) return embedding.values ?? embedding.embedding;
  if (typeof raw.embedding === 'string' || Array.isArray(raw.embedding)) return raw.embedding;
  if (Array.isArray(raw.embeddings)) {
    const first = raw.embeddings[0];
    const record = asRecord(first);
    return record ? (record.values ?? record.embedding) : first;
  }
  const embeddings = asRecord(raw.embeddings);
  if (!embeddings) return undefined;
  const float = embeddings.float;
  return Array.isArray(float) ? float[0] : (float ?? embeddings.values);
}

function parseVector(json: unknown): number[] {
  const candidate = embeddingCandidate(json);
  if (typeof candidate === 'string') return decodeBase64Vector(candidate) ?? [];
  return decodeFloatArray(candidate) ?? [];
}

function checkDimensions(vector: number[], expected: number): number[] {
  if (!vector.length) throw new Error('Embedding 返回空向量');
  if (expected > 0 && vector.length !== expected) {
    throw new Error(`Embedding 维度不匹配：期望 ${expected}，实际 ${vector.length}`);
  }
  return vector;
}

async function readErrorDetail(res: Response): Promise<string> {
  const detail = (await res.text().catch(() => '')).replace(/\s+/g, ' ').slice(0, 120);
  return detail ? `: ${detail}` : '';
}

/** 自适应 Embedding 客户端；首次成功后会缓存协议方言，不会在后续请求重复 404 探测。 */
export function createEmbeddingClient(config: EmbeddingEndpointConfig, fetchImpl: typeof fetch = fetch): SharedEmbeddingService {
  const timeoutMs = config.timeoutMs ?? 30_000;
  let resolved: EmbeddingDialect | undefined;
  const embed = async (text: string, signal?: AbortSignal): Promise<number[]> => {
    const order = hintDialects(config.baseUrl);
    if (resolved) {
      const index = order.indexOf(resolved);
      if (index > 0) order.splice(index, 1);
      if (index !== 0) order.unshift(resolved);
    }
    let lastError: Error | undefined;
    for (const dialect of order) {
      if (signal?.aborted) throw signal.reason ?? new DOMException('Aborted', 'AbortError');
      const candidate = buildCandidate(dialect, config, text);
      const timeout = AbortSignal.timeout(timeoutMs);
      const requestSignal = signal ? AbortSignal.any([signal, timeout]) : timeout;
      const res = await fetchImpl(candidate.url, {
        method: 'POST',
        headers: candidate.headers,
        body: JSON.stringify(candidate.body),
        signal: requestSignal,
      });
      if (!res.ok) {
        const error = new Error(`Embedding 请求失败 HTTP ${res.status}${await readErrorDetail(res)}`);
        if (res.status === 404 || res.status === 405 || res.status === 415) {
          lastError = error;
          continue;
        }
        throw error;
      }
      let json: unknown;
      try {
        json = await res.json();
      } catch {
        throw new Error('Embedding 响应不是合法 JSON');
      }
      const vector = checkDimensions(parseVector(json), config.dimensions ?? 0);
      resolved = dialect;
      return vector;
    }
    throw lastError ?? new Error('Embedding 请求失败：无可用协议端点');
  };
  return { model: config.model, embed };
}
