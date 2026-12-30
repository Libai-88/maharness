/**
 * server/acp/cli.ts —— ACP Server stdio 启动入口（供 `maharness acp`、Zed / JetBrains agent_servers 配置调用）
 * 用法：npx tsx server/acp/cli.ts [--url http://127.0.0.1:3000]
 * 环境变量：MAHARNESS_URL（宿主地址）、MAHARNESS_API_TOKEN（headless 鉴权令牌）、MAHARNESS_ACP_REQUIRE_TOKEN=1（强制 authenticate）
 */
// 铁律：ACP 要求 stdout 纯净承载 JSON-RPC，任何意外 console.log 一律改道 stderr
console.log = (...args: unknown[]) => process.stderr.write(`${args.map(String).join(' ')}\n`);

import { spawn } from 'node:child_process';
import { join, resolve } from 'node:path';
import { AcpAgentServer } from './agent-server';
import { JsonRpcLinePeer } from './stdio-jsonrpc';

function parseUrlArg(): string {
  const idx = process.argv.indexOf('--url');
  if (idx >= 0 && process.argv[idx + 1]) return process.argv[idx + 1];
  return process.env.MAHARNESS_URL || 'http://127.0.0.1:3000';
}

async function probeHealth(baseUrl: string, timeoutMs = 3000): Promise<boolean> {
  try {
    const res = await fetch(`${baseUrl.replace(/\/+$/, '')}/api/health`, { signal: AbortSignal.timeout(timeoutMs) });
    return res.ok;
  } catch {
    return false;
  }
}

function spawnDetachedHost(rootDir: string): void {
  const entry = join(rootDir, 'bin', 'maharness.js');
  const child = spawn(process.execPath, [entry], {
    cwd: rootDir,
    detached: true,
    stdio: 'ignore', // 绝不把宿主 stdout 接到 ACP stdio，防止日志混入协议流
    env: { ...process.env, MAHARNESS_NO_OPEN: '1' },
    windowsHide: true,
  });
  child.unref();
}

async function ensureHostAvailable(baseUrl: string): Promise<void> {
  if (await probeHealth(baseUrl)) return;
  if (process.env.MAHARNESS_ACP_NO_SPAWN === '1') {
    throw new Error(`maharness 宿主不可达（${baseUrl}），请先启动 maharness 或去掉 MAHARNESS_ACP_NO_SPAWN`);
  }
  const rootDir = resolve(__dirname, '..', '..');
  process.stderr.write(`[acp] 本地宿主未运行，正在自动拉起（日志静默，不占 ACP stdio）：${baseUrl}\n`);
  spawnDetachedHost(rootDir);
  const deadline = Date.now() + 60_000;
  while (Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 500));
    if (await probeHealth(baseUrl, 2000)) return;
  }
  throw new Error(`自动拉起 maharness 宿主超时（60s）：${baseUrl}`);
}

async function main(): Promise<void> {
  const baseUrl = parseUrlArg().replace(/\/+$/, '');
  await ensureHostAvailable(baseUrl);
  const token = process.env.MAHARNESS_API_TOKEN || undefined;
  let agent: AcpAgentServer | undefined;
  const peer = new JsonRpcLinePeer(process.stdin, process.stdout, {
    onRequest: (method, params) => {
      if (!agent) return Promise.reject(new Error('ACP agent 尚未初始化'));
      return agent.handleRequest(method, params);
    },
    onNotification: (method, params) => agent?.handleNotification(method, params),
    onClose: () => process.exit(0),
  });
  agent = new AcpAgentServer({
    peer,
    baseUrl,
    ...(token ? { token } : {}),
    requireToken: process.env.MAHARNESS_ACP_REQUIRE_TOKEN === '1' || !!token,
  });
  process.stderr.write(`[acp] maharness ACP Server 已就绪（协议版本 1，宿主 ${baseUrl}）\n`);
}

void main().catch((err) => {
  process.stderr.write(`[acp] 启动失败: ${err instanceof Error ? err.message : String(err)}\n`);
  process.exit(1);
});
