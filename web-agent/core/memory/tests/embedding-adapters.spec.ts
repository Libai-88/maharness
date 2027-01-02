/** 多协议 Embedding 端点与运行时缓存（离线本地 HTTP 模拟，无需真实模型）。 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { createEmbeddingClient } from '../../shared/embedding-client';
import { createEmbeddingRuntime } from '../runtime-embedding';
import { normalizeEmbeddingConfig } from '../embedding-config';

interface Recorded {
  url: string;
  headers: Record<string, string | string[] | undefined>;
  body: Record<string, unknown>;
}

async function startServer(
  handler: (req: IncomingMessage, res: ServerResponse, body: string) => void,
): Promise<{ url: string; close: () => Promise<void> }> {
  const server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => chunks.push(chunk));
    req.on('end', () => handler(req, res, Buffer.concat(chunks).toString('utf8')));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  return {
    url: `http://127.0.0.1:${address.port}`,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

function json(res: ServerResponse, status: number, payload: unknown): void {
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(payload));
}

test('Ollama 原生端点：/v1/embeddings 404 后自动切换 /api/embed 并记住方言', async () => {
  const requests: Recorded[] = [];
  const srv = await startServer((req, res, body) => {
    requests.push({
      url: req.url ?? '',
      headers: req.headers,
      body: JSON.parse(body || '{}') as Record<string, unknown>,
    });
    if (req.url === '/v1/embeddings') {
      json(res, 404, { error: 'not found' });
      return;
    }
    if (req.url === '/api/embed') {
      json(res, 200, { embeddings: [[1, 2, 3, 4]] });
      return;
    }
    json(res, 500, { error: 'unexpected path' });
  });
  try {
    const client = createEmbeddingClient({ baseUrl: `${srv.url}/v1`, model: 'nomic-embed-text' });
    assert.deepEqual(await client.embed('问题一'), [1, 2, 3, 4]);
    assert.deepEqual(
      requests.map((item) => item.url),
      ['/v1/embeddings', '/api/embed'],
    );
    assert.deepEqual(requests[1]?.body, { model: 'nomic-embed-text', input: '问题一' });
    assert.deepEqual(await client.embed('问题二'), [1, 2, 3, 4]);
    assert.deepEqual(
      requests.slice(2).map((item) => item.url),
      ['/api/embed'],
    );
  } finally {
    await srv.close();
  }
});

test('Gemini 原生端点：:embedContent + x-goog-api-key + content.parts', async () => {
  const requests: Recorded[] = [];
  const srv = await startServer((req, res, body) => {
    requests.push({
      url: req.url ?? '',
      headers: req.headers,
      body: JSON.parse(body || '{}') as Record<string, unknown>,
    });
    json(res, 200, { embedding: { values: [0.5, 0.25] } });
  });
  try {
    const client = createEmbeddingClient({
      baseUrl: `${srv.url}/v1beta`,
      model: 'gemini-embedding-001',
      apiKey: 'gkey',
    });
    assert.deepEqual(await client.embed('gemini input'), [0.5, 0.25]);
    const request = requests[0];
    assert.equal(request?.url, '/v1beta/models/gemini-embedding-001:embedContent');
    assert.equal(request?.headers['x-goog-api-key'], 'gkey');
    assert.equal(request?.headers.authorization, undefined);
    assert.deepEqual(request?.body, {
      model: 'models/gemini-embedding-001',
      content: { parts: [{ text: 'gemini input' }] },
    });
  } finally {
    await srv.close();
  }
});

test('Cohere v2 与 Azure OpenAI：方言路径、鉴权头与响应解析', async () => {
  const requests: Recorded[] = [];
  const srv = await startServer((req, res, body) => {
    requests.push({
      url: req.url ?? '',
      headers: req.headers,
      body: JSON.parse(body || '{}') as Record<string, unknown>,
    });
    if (req.url === '/v2/embed') {
      json(res, 200, { embeddings: { float: [[4, 5, 6]] } });
      return;
    }
    if (req.url?.startsWith('/openai/deployments/dep/embeddings')) {
      json(res, 200, { data: [{ embedding: [7, 8] }] });
      return;
    }
    json(res, 500, { error: 'unexpected path' });
  });
  try {
    const cohere = createEmbeddingClient({ baseUrl: `${srv.url}/v2`, model: 'embed-english-v3', apiKey: 'ckey' });
    assert.deepEqual(await cohere.embed('cohere input'), [4, 5, 6]);
    const cohereRequest = requests[0];
    assert.equal(cohereRequest?.url, '/v2/embed');
    assert.equal(cohereRequest?.headers.authorization, 'Bearer ckey');
    assert.deepEqual(cohereRequest?.body, {
      model: 'embed-english-v3',
      texts: ['cohere input'],
      input_type: 'search_document',
      embedding_types: ['float'],
    });

    const azure = createEmbeddingClient({
      baseUrl: `${srv.url}/openai/deployments/dep`,
      model: 'text-embedding-3-large',
      apiKey: 'akey',
    });
    assert.deepEqual(await azure.embed('azure input'), [7, 8]);
    const azureRequest = requests[1];
    assert.equal(azureRequest?.url, '/openai/deployments/dep/embeddings?api-version=2024-02-01');
    assert.equal(azureRequest?.headers['api-key'], 'akey');
    assert.equal(azureRequest?.headers.authorization, undefined);
    assert.deepEqual(azureRequest?.body, { model: 'text-embedding-3-large', input: 'azure input' });
  } finally {
    await srv.close();
  }
});

test('OpenAI base64 浮点向量响应可解析', async () => {
  const floats = new Float32Array([1.5, -2, 0.25, 3]);
  const encoded = Buffer.from(floats.buffer).toString('base64');
  const srv = await startServer((_req, res) => json(res, 200, { data: [{ embedding: encoded }] }));
  try {
    const client = createEmbeddingClient({ baseUrl: `${srv.url}/v1`, model: 'text-embedding-3-small' });
    const vector = await client.embed('base64 input');
    assert.equal(vector.length, 4);
    assert.ok(Math.abs(vector[0]! - 1.5) < 1e-5);
    assert.ok(Math.abs(vector[1]! + 2) < 1e-5);
    assert.ok(Math.abs(vector[2]! - 0.25) < 1e-5);
    assert.ok(Math.abs(vector[3]! - 3) < 1e-5);
  } finally {
    await srv.close();
  }
});

test('Embedding 运行时 LRU 缓存：同文本零请求、返回副本隔离、配置变更清空缓存', async () => {
  let requestCount = 0;
  const srv = await startServer((_req, res) => {
    requestCount += 1;
    json(res, 200, { data: [{ embedding: [1, 2, 3, 4] }] });
  });
  try {
    const config = normalizeEmbeddingConfig({
      enabled: true,
      baseUrl: `${srv.url}/v1`,
      model: 'lru-embed',
      apiKeyEnv: '',
      dimensions: 4,
      timeoutMs: 2000,
    });
    const runtime = createEmbeddingRuntime(config, {});
    const first = await runtime.embedText('default', '重复的文本', () => {});
    assert.deepEqual(first, [1, 2, 3, 4]);
    first![0] = 99;
    const second = await runtime.embedText('default', '重复的文本', () => {});
    assert.deepEqual(second, [1, 2, 3, 4]);
    assert.equal(requestCount, 1);
    assert.equal(runtime.usage['default']?.calls, 1);

    runtime.setConfig({ ...config, model: 'lru-embed-2' });
    const third = await runtime.embedText('default', '重复的文本', () => {});
    assert.deepEqual(third, [1, 2, 3, 4]);
    assert.equal(requestCount, 2);
    assert.equal(runtime.usage['default']?.calls, 2);
  } finally {
    await srv.close();
  }
});
