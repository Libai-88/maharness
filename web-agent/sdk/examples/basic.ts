/**
 * 示例 01：最小 API 客户端调用（创建会话、发起运行、等待结果）。
 * 运行：tsx sdk/examples/basic.ts http://localhost:3000 <model> <provider>
 */
import { MaharnessClient } from '../client';
import { runHeadless } from '../headless';

const [baseUrl = 'http://localhost:3000', model = 'm', provider = 'p'] = process.argv.slice(2);

async function main(): Promise<void> {
  const client = new MaharnessClient({ baseUrl });
  const caps = await client.capabilities();
  console.log('服务能力：', Object.keys(caps).join(', '));
  const session = await client.createSession({ model, provider });
  const result = await runHeadless(client, {
    prompt: '用一句话介绍 maharness 的本地 Agent Harness 定位',
    model,
    provider,
    sessionId: session.id,
    onEvent: (event) => console.log(`[${event.seq}] ${event.type}`),
  });
  console.log(JSON.stringify({ sessionId: result.sessionId, status: result.status, answer: result.answer }, null, 2));
}

void main();
