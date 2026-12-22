/** 对话图片输入：真实 HTTP 路由 → 存储 → 模型请求体与幂等语义的回归测试。 */
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:http';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

const tmp = mkdtempSync(join(tmpdir(), 'mh-chat-images-'));
const dataDir = join(tmp, 'data');
const pluginsDir = join(tmp, 'plugins');
mkdirSync(dataDir, { recursive: true });
mkdirSync(pluginsDir, { recursive: true });

async function freePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as { port: number }).port;
  await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
  return port;
}

const port = await freePort();
process.env.AGENT_ROOT = join(import.meta.dirname, '..', '..');
process.env.PORT = String(port);
process.env.AGENT_DATA_DIR = dataDir;
process.env.AGENT_USER_PLUGINS_DIR = pluginsDir;
process.env.SANDBOX_ROOT = join(tmp, 'workspace');
process.env.MAHARNESS_SECRET_KEY_ACL = '0';
process.env.AGENT_ALLOW_PRIVATE_URLS = '1';

const { startServer } = await import('../index');
const { refreshChatProviders } = await import('../routes/shared');
const base = `http://127.0.0.1:${port}`;
let started: Awaited<ReturnType<typeof startServer>> | undefined;
let providerServer: Server | undefined;
let sessionId = '';
const providerRequests: Array<{ messages?: Array<{ role: string; content: unknown }> }> = [];

const IMG_A = 'data:image/png;base64,AAAA';
const IMG_B = 'data:image/jpeg;base64,BBBB';

function imageUrlsOf(body: { messages?: Array<{ role: string; content: unknown }> }): string[] {
  const urls: string[] = [];
  for (const message of body.messages ?? []) {
    if (!Array.isArray(message.content)) continue;
    for (const part of message.content as Array<{ type?: string; image_url?: { url?: string } }>) {
      if (part?.type === 'image_url' && part.image_url?.url) urls.push(part.image_url.url);
    }
  }
  return urls;
}

async function startFakeProvider(): Promise<Server> {
  const server = createServer((req, res) => {
    let raw = '';
    req.on('data', (chunk) => {
      raw += chunk;
    });
    req.on('end', () => {
      try {
        providerRequests.push(JSON.parse(raw) as (typeof providerRequests)[number]);
      } catch {
        providerRequests.push({});
      }
      res.writeHead(200, { 'Content-Type': 'text/event-stream', Connection: 'keep-alive', 'Cache-Control': 'no-cache' });
      res.write('data: {"choices":[{"delta":{"content":"收到图片"}}]}\n\n');
      res.write('data: {"usage":{"prompt_tokens":10,"completion_tokens":2}}\n\n');
      res.end('data: [DONE]\n\n');
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return server;
}

async function waitIdle(): Promise<void> {
  for (let i = 0; i < 400; i++) {
    if (!started?.store.runs.active('default', sessionId).some((run) => !run.parentId)) return;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error('等待任务结束超时');
}

async function createRun(body: Record<string, unknown>, headers: Record<string, string> = {}): Promise<Response> {
  return fetch(`${base}/api/v2/sessions/${sessionId}/runs`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: JSON.stringify(body),
  });
}

before(async () => {
  providerServer = await startFakeProvider();
  const providerPort = (providerServer.address() as { port: number }).port;
  started = await startServer();
  started.store.upsertProvider({
    id: 'image-provider',
    label: 'Image Provider',
    baseUrl: `http://127.0.0.1:${providerPort}/v1`,
    apiKey: 'image-key',
    model: 'vision-model',
    protocol: 'openai',
  });
  started.store.upsertModel({
    providerId: 'image-provider',
    modelId: 'vision-model',
    contextWindow: 32000,
    maxOutput: 4096,
    vision: 1,
    tools: 1,
    reasoning: 0,
    priceIn: 0,
    priceOut: 0,
    latencyMs: 0,
    privacyTier: 'local',
    riskLevel: 'low',
    source: 'manual',
    enabled: 1,
  });
  refreshChatProviders(started.kernel, started.store);
  sessionId = started.store.createSession('vision-model', 'image-provider', 'default').id;
});

after(async () => {
  started?.server.close();
  started?.closeEnvWatcher();
  await started?.runs.shutdown();
  started?.store.close();
  try {
    await started?.kernel.stop();
  } catch {
    /* 清理失败不影响断言 */
  }
  await new Promise<void>((resolve) => providerServer?.close(() => resolve()) ?? resolve());
  rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

describe('对话图片输入', () => {
  test('合法图片随消息落库、传给模型，并在下一轮历史中延续', async () => {
    const first = await createRun({ message: '看看这张图', images: [IMG_A] });
    assert.equal(first.status, 202);
    await waitIdle();
    const firstRequest = providerRequests.at(-1);
    assert.ok(firstRequest, '模型应收到请求');
    assert.ok(imageUrlsOf(firstRequest).includes(IMG_A), '当前消息的图片应进入模型请求体');

    const listed = await fetch(`${base}/api/sessions/${sessionId}/messages`);
    assert.equal(listed.status, 200);
    const messages = (await listed.json()) as Array<{ role: string; content: string | null; images?: string[] }>;
    const saved = messages.filter((message) => message.role === 'user').at(-1);
    assert.equal(saved?.content, '看看这张图');
    assert.deepEqual(saved?.images, [IMG_A], '历史接口应返回落库的图片');

    const second = await createRun({ message: '继续分析', images: [IMG_B] });
    assert.equal(second.status, 202);
    await waitIdle();
    const urls = imageUrlsOf(providerRequests.at(-1) ?? {});
    assert.ok(urls.includes(IMG_A), '上一轮带图消息的图片应延续到下一轮上下文');
    assert.ok(urls.includes(IMG_B), '当前消息的图片应进入模型请求体');
  });

  test('非法图片被拒绝且不会创建任务或消息', async () => {
    const runsBefore = started!.store.runs.list('default', sessionId).length;
    const messagesBefore = started!.store.listMessages(sessionId).length;
    const cases: Array<[string, unknown]> = [
      ['非 data URL', ['https://example.com/a.png']],
      ['不支持的图片类型', ['data:image/svg+xml;base64,AAAA']],
      ['数量超过上限', [IMG_A, IMG_A, IMG_A, IMG_A, IMG_A]],
      ['单张超出体积上限', [`data:image/png;base64,${'A'.repeat(4_000_050)}`]],
      ['非数组', IMG_A],
    ];
    for (const [label, images] of cases) {
      const response = await createRun({ message: `非法图片-${label}`, images });
      assert.equal(response.status, 400, `${label} 应被拒绝`);
      assert.equal(((await response.json()) as { code?: string }).code, 'INVALID_IMAGES', `${label} 应返回 INVALID_IMAGES`);
    }
    const legacy = await fetch(`${base}/api/sessions/${sessionId}/chat`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ message: '旧接口非法图片', images: ['data:text/plain;base64,AAAA'] }),
    });
    assert.equal(legacy.status, 400);
    assert.equal(((await legacy.json()) as { code?: string }).code, 'INVALID_IMAGES');
    assert.equal(started!.store.runs.list('default', sessionId).length, runsBefore);
    assert.equal(started!.store.listMessages(sessionId).length, messagesBefore);
  });

  test('带图请求体超过普通 JSON 上限时仍可提交', async () => {
    const large = Array.from({ length: 4 }, (_, index) => `data:image/png;base64,${String(index).repeat(1_350_000)}`);
    const response = await createRun({ message: '大图', images: large });
    assert.equal(response.status, 202, '带图发送入口应允许更大的请求体');
    await waitIdle();
    const urls = imageUrlsOf(providerRequests.at(-1) ?? {});
    for (const image of large) assert.ok(urls.includes(image));
  });

  test('幂等键相同但图片不同时拒绝，图片一致时复用原任务', async () => {
    const key = 'image-idem-key';
    const first = await createRun({ message: '幂等图片', images: [IMG_A] }, { 'Idempotency-Key': key });
    assert.equal(first.status, 202);
    const { runId } = (await first.json()) as { runId: string };
    await waitIdle();

    const conflict = await createRun({ message: '幂等图片', images: [IMG_B] }, { 'Idempotency-Key': key });
    assert.equal(conflict.status, 409);
    assert.equal(((await conflict.json()) as { code?: string }).code, 'IDEMPOTENCY_CONFLICT');

    const replay = await createRun({ message: '幂等图片', images: [IMG_A] }, { 'Idempotency-Key': key });
    assert.equal(replay.status, 202);
    assert.equal(((await replay.json()) as { runId: string }).runId, runId);
  });

  test('纯图片消息可省略文字，任务目标回退为图片占位并正常调用模型', async () => {
    const response = await createRun({ message: '', images: [IMG_A] });
    assert.equal(response.status, 202);
    const { runId } = (await response.json()) as { runId: string };
    await waitIdle();
    assert.ok(imageUrlsOf(providerRequests.at(-1) ?? {}).includes(IMG_A));
    assert.equal(started!.store.runs.get(runId, 'default')?.objective, '（图片）');

    const listed = await fetch(`${base}/api/sessions/${sessionId}/messages`);
    const messages = (await listed.json()) as Array<{ role: string; content: string | null; images?: string[] }>;
    const saved = messages.filter((message) => message.role === 'user').at(-1);
    assert.equal(saved?.content, '');
    assert.deepEqual(saved?.images, [IMG_A]);
  });

  test('空文本无图片仍拒绝，旧对话路由同样接受纯图片消息', async () => {
    const v2 = await createRun({ message: '' });
    assert.equal(v2.status, 400);
    const legacyEmpty = await fetch(`${base}/api/sessions/${sessionId}/chat`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ message: '' }),
    });
    assert.equal(legacyEmpty.status, 400);
    assert.equal(((await legacyEmpty.json()) as { code?: string }).code, 'INVALID_MESSAGE');

    const legacyImageOnly = await fetch(`${base}/api/sessions/${sessionId}/chat`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ images: [IMG_B] }),
    });
    assert.equal(legacyImageOnly.status, 200);
    await legacyImageOnly.body?.cancel();
    await waitIdle();
    const saved = started!.store
      .listMessages(sessionId)
      .filter((message) => message.role === 'user')
      .at(-1);
    assert.equal(saved?.content, '');
    assert.deepEqual(saved?.images, [IMG_B]);
  });
});
