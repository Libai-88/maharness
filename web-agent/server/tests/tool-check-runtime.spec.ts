/** `confirm_tool_support` 探测结果进入运行时工具面的真实 HTTP 契约测试。 */
import { describe, test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:http';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import type { AddressInfo } from 'node:net';
import { capabilityFor } from '../../core/chat/provider';

const tmp = mkdtempSync(join(tmpdir(), 'mh-tool-check-runtime-'));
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

const { startServer } = await import('../index');
const { getChatRuntime } = await import('../http/chat-service');
const base = `http://127.0.0.1:${port}`;
let started: Awaited<ReturnType<typeof startServer>> | undefined;
let probe: Server | undefined;
let probeMode: 'confirm' | 'text' | 'fail' = 'confirm';

function probeBase(): string {
  const address = probe?.address() as AddressInfo | null;
  assert.ok(address, 'probe server should be listening');
  return `http://127.0.0.1:${address.port}`;
}

function runtimeTools(): boolean | undefined {
  const runtime = getChatRuntime(started!.kernel);
  const provider = runtime?.providers.find((item) => item.id === 'probe-runtime');
  return provider ? capabilityFor(provider, 'probe-model')?.tools : undefined;
}

before(async () => {
  probe = createServer((req, res) => {
    let raw = '';
    req.on('data', (chunk: Buffer) => {
      raw += chunk.toString('utf8');
    });
    req.on('end', () => {
      if (probeMode === 'fail') {
        res.writeHead(500, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: 'probe unavailable' }));
        return;
      }
      const nonce =
        probeMode === 'confirm'
          ? (JSON.parse(raw) as { tools?: { function?: { parameters?: { properties?: { nonce?: { enum?: string[] } } } } }[] }).tools?.[0]
              ?.function?.parameters?.properties?.nonce?.enum?.[0]
          : undefined;
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(
        JSON.stringify({
          model: 'probe-model',
          choices: [
            {
              message: {
                role: 'assistant',
                content: nonce ? null : 'no tool call',
                ...(nonce
                  ? {
                      tool_calls: [
                        {
                          id: 'call_probe',
                          type: 'function',
                          function: {
                            name: 'confirm_tool_support',
                            arguments: JSON.stringify({ nonce }),
                          },
                        },
                      ],
                    }
                  : {}),
              },
            },
          ],
          usage: { prompt_tokens: 1, completion_tokens: 1 },
        }),
      );
    });
  });
  await new Promise<void>((resolve) => probe!.listen(0, '127.0.0.1', resolve));
  probe.unref();

  started = await startServer();
  started.store.upsertProvider({
    id: 'probe-runtime',
    label: 'Probe Runtime',
    baseUrl: probeBase(),
    apiKey: 'probe-key',
    model: 'probe-model',
    protocol: 'openai',
  });
  started.store.upsertModel({
    providerId: 'probe-runtime',
    modelId: 'probe-model',
    contextWindow: 8192,
    maxOutput: 1024,
    vision: 0,
    tools: 1,
    reasoning: 0,
    priceIn: 0,
    priceOut: 0,
    source: 'pulled',
    enabled: 1,
  });
  const { refreshChatProviders } = await import('../routes/shared');
  refreshChatProviders(started.kernel, started.store);
});

after(async () => {
  started?.server.close();
  started?.closeEnvWatcher();
  await started?.runs.shutdown();
  started?.store.close();
  try {
    await started?.kernel.stop();
  } catch {
    /* 测试清理不影响断言结果 */
  }
  probe?.close();
  delete process.env.AGENT_ALLOW_PRIVATE_URLS;
  rmSync(tmp, { recursive: true, force: true });
});

describe('POST /api/providers/:id/tool-check 的运行时副作用', () => {
  test('confirmed 打开工具面，传输失败不改判定，not_confirmed 关闭工具面', async () => {
    process.env.AGENT_ALLOW_PRIVATE_URLS = '1';

    probeMode = 'confirm';
    const confirmed = await fetch(`${base}/api/providers/probe-runtime/tool-check`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ model: 'probe-model' }),
    });
    assert.equal(confirmed.status, 200);
    assert.equal(((await confirmed.json()) as { status: string }).status, 'confirmed');
    assert.equal(runtimeTools(), true);

    probeMode = 'fail';
    const failed = await fetch(`${base}/api/providers/probe-runtime/tool-check`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ model: 'probe-model' }),
    });
    assert.equal(failed.status, 502);
    assert.equal(((await failed.json()) as { status: string }).status, 'unknown');
    assert.equal(started?.store.runs.modelToolCheck('probe-runtime', 'probe-model')?.status, 'confirmed');
    assert.equal(runtimeTools(), true);

    probeMode = 'text';
    const notConfirmed = await fetch(`${base}/api/providers/probe-runtime/tool-check`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ model: 'probe-model' }),
    });
    assert.equal(notConfirmed.status, 200);
    assert.equal(((await notConfirmed.json()) as { status: string }).status, 'not_confirmed');
    assert.equal(runtimeTools(), false);
  });
});
