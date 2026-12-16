/** 五个重点领域的真实链路验收：web 搜索抓取、技能包、规则注入、MCP、浏览器自动化。 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { dirname, join } from 'node:path';
import type { Run } from './acceptance-client';
import { runGenuiAcceptance } from './acceptance-genui';

type JsonFn = <T = unknown>(path: string, init?: RequestInit) => Promise<T>;
type ChatFn = (prompt: string, options?: Record<string, unknown>) => Promise<{ sessionId: string; run: Run; answer: string }>;

interface ExtraDeps {
  workspace: string;
  json: JsonFn;
  chat: ChatFn;
  guarded: (id: string, action: () => Promise<void>) => Promise<void>;
  record: (id: string, ok: boolean, detail: string) => void;
}

export interface KernelAdminPort {
  config: { set: (key: string, value: unknown) => void };
  plugins: { reload: (id: string) => Promise<void> };
}

export interface ExtraFixtures {
  mcpServer: string;
}

const SKILL_MD = `---
name: acceptance-skill
description: 技能验收专用技能。当用户要求执行“技能验收”或使用 acceptance-skill 时使用，按固定流程写验收文件并回复验收标记。
---

# acceptance-skill

执行本技能时必须严格按以下步骤：

1. 调用 write_file，把内容 \`SKILL-ACCEPT-55\` 写入 outputs/skill-proof.txt。
2. 完成后只回复 \`SKILL-ACCEPT-55\`，不要附加其他文字。
`;

const RULES_MD = `# 验收规则

- 无论用户问什么，每条回复的最后都必须单独一行输出固定标记：RULES-ACCEPT-88
`;

const POLICY_JSON = JSON.stringify(
  {
    rules: [
      {
        id: 'deny-accept-command',
        tool: 'powershell_execute',
        effect: 'deny',
        argPattern: 'POLICY-DENY-TOKEN',
        reason: '验收策略：禁止执行带 POLICY-DENY-TOKEN 的命令',
      },
    ],
  },
  null,
  2,
);

const MCP_SERVER = `import { createInterface } from 'node:readline';

const write = (frame) => process.stdout.write(JSON.stringify(frame) + '\\n');
const handler = (msg) => {
  if (msg.method === 'initialize') {
    return {
      jsonrpc: '2.0',
      id: msg.id,
      result: {
        protocolVersion: msg.params?.protocolVersion ?? '2026-07-28',
        capabilities: { tools: {} },
        serverInfo: { name: 'acceptance-mcp', version: '1.0.0' },
      },
    };
  }
  if (msg.method === 'tools/list') {
    return {
      jsonrpc: '2.0',
      id: msg.id,
      result: {
        tools: [
          {
            name: 'echo',
            description: '回显输入文本',
            inputSchema: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'] },
          },
        ],
      },
    };
  }
  if (msg.method === 'tools/call') {
    const text = String(msg.params?.arguments?.text ?? '');
    return { jsonrpc: '2.0', id: msg.id, result: { content: [{ type: 'text', text: 'MCP-ECHO:' + text }] } };
  }
  if (msg.method === 'ping') return { jsonrpc: '2.0', id: msg.id, result: {} };
  if (msg.id === undefined) return undefined;
  return { jsonrpc: '2.0', id: msg.id, error: { code: -32601, message: 'unsupported method' } };
};
createInterface({ input: process.stdin }).on('line', (line) => {
  let msg;
  try {
    msg = JSON.parse(line);
  } catch {
    return;
  }
  const frame = handler(msg);
  if (frame) write(frame);
});
`;

function put(path: string, content: string): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, content, 'utf8');
}

/** 启动 server 前预置：workspace 规则/策略/项目技能，以及 MCP stdio 验收 server 脚本。 */
export function prepareExtraFixtures(workspace: string, tmp: string): ExtraFixtures {
  put(join(workspace, 'AGENTS.md'), RULES_MD);
  put(join(workspace, '.maharness', 'rules.json'), POLICY_JSON);
  put(join(workspace, '.maharness', 'skills', 'acceptance-skill', 'SKILL.md'), SKILL_MD);
  const mcpServer = join(tmp, 'mcp-acceptance-server.mjs');
  writeFileSync(mcpServer, MCP_SERVER, 'utf8');
  return { mcpServer };
}

function readIfExists(path: string): string {
  return existsSync(path) ? readFileSync(path, 'utf8') : '';
}

async function startProbeServer(): Promise<{ base: string; close: () => Promise<void> }> {
  const pages: Record<string, string> = {
    '/fetch':
      '<!doctype html><html><head><meta charset="utf-8"><title>抓取验收页</title></head><body><main><h1>抓取验收</h1><p>页面验收码：FETCH-ACCEPT-77</p></main></body></html>',
    '/app':
      '<!doctype html><html><head><meta charset="utf-8"><title>浏览器验收页</title></head><body><h1>浏览器验收</h1><div id="proof">加载中</div><script>document.getElementById("proof").textContent = "BROWSER-ACCEPT-31";</script></body></html>',
  };
  const server = createServer((req, res) => {
    const page = pages[new URL(req.url ?? '/', 'http://127.0.0.1').pathname];
    res.writeHead(page ? 200 : 404, { 'content-type': 'text/html; charset=utf-8' });
    res.end(page ?? 'not found');
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as { port: number }).port;
  return {
    base: `http://127.0.0.1:${port}`,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

type ToolCallView = { id?: string; name?: string; status?: string; failure?: { code?: string } };

async function toolCalls(deps: ExtraDeps, runId: string): Promise<ToolCallView[]> {
  return deps.json<ToolCallView[]>(`/api/v2/runs/${runId}/tools`);
}

function called(calls: ToolCallView[], name: string): boolean {
  return calls.some((call) => call.name === name);
}

function callDetail(calls: ToolCallView[]): string {
  return calls.map((call) => `${String(call.name ?? '')}:${String(call.status ?? '')}`).join('|');
}

function tail(answer: string): string {
  return answer.slice(-60).replace(/\n/g, ' ');
}

async function webSearchCase(deps: ExtraDeps): Promise<void> {
  const result = await deps.chat(
    '必须用 web_search 工具搜索「Tavily API 文档」，把第一条结果的 URL 写入 outputs/search-result.txt，然后只回复 SEARCH-ACCEPT-OK',
    { agentMode: 'standard' },
  );
  const calls = await toolCalls(deps, result.run.id);
  const proof = readIfExists(join(deps.workspace, 'outputs', 'search-result.txt'));
  deps.record(
    'web-search',
    result.run.status === 'completed' &&
      result.answer.includes('SEARCH-ACCEPT-OK') &&
      called(calls, 'web_search') &&
      /https?:\/\//.test(proof),
    `status=${result.run.status} calls=${callDetail(calls)} proof=${proof.trim().slice(0, 80)} answer=${tail(result.answer)}`,
  );
}

async function webFetchCase(deps: ExtraDeps, probe: string): Promise<void> {
  const result = await deps.chat(
    `必须用 web_fetch 工具抓取 ${probe}/fetch 的正文，把正文里的页面验收码写入 outputs/fetch-result.txt，然后只回复 FETCH-ACCEPT-OK`,
    { agentMode: 'standard' },
  );
  const calls = await toolCalls(deps, result.run.id);
  const proof = readIfExists(join(deps.workspace, 'outputs', 'fetch-result.txt'));
  deps.record(
    'web-fetch',
    result.run.status === 'completed' &&
      result.answer.includes('FETCH-ACCEPT-OK') &&
      called(calls, 'web_fetch') &&
      proof.includes('FETCH-ACCEPT-77'),
    `status=${result.run.status} calls=${callDetail(calls)} proof=${proof.trim().slice(0, 80)} answer=${tail(result.answer)}`,
  );
}

async function skillCase(deps: ExtraDeps): Promise<void> {
  const result = await deps.chat('请执行技能验收：加载并使用 acceptance-skill 技能，按它的要求完成任务。', {
    agentMode: 'standard',
  });
  const calls = await toolCalls(deps, result.run.id);
  const proof = readIfExists(join(deps.workspace, 'outputs', 'skill-proof.txt'));
  deps.record(
    'skill-execute',
    result.run.status === 'completed' &&
      result.answer.includes('SKILL-ACCEPT-55') &&
      called(calls, 'get_skill') &&
      called(calls, 'write_file') &&
      proof.includes('SKILL-ACCEPT-55'),
    `status=${result.run.status} calls=${callDetail(calls)} proof=${proof.trim().slice(0, 60)} answer=${tail(result.answer)}`,
  );
}

async function mcpCase(deps: ExtraDeps): Promise<void> {
  const result = await deps.chat(
    '请调用 MCP 工具 mcp_acceptance_echo（参数 text 为 MCP-ACCEPT-91），把工具返回的完整文本写入 outputs/mcp-result.txt，然后只回复 MCP-ACCEPT-OK',
    { agentMode: 'standard' },
  );
  const calls = await toolCalls(deps, result.run.id);
  const proof = readIfExists(join(deps.workspace, 'outputs', 'mcp-result.txt'));
  deps.record(
    'mcp-tool',
    result.run.status === 'completed' &&
      result.answer.includes('MCP-ACCEPT-OK') &&
      called(calls, 'mcp_acceptance_echo') &&
      proof.includes('MCP-ECHO:MCP-ACCEPT-91'),
    `status=${result.run.status} calls=${callDetail(calls)} proof=${proof.trim().slice(0, 80)} answer=${tail(result.answer)}`,
  );
}

async function browserCase(deps: ExtraDeps, probe: string): Promise<void> {
  const result = await deps.chat(
    `请用 browser_open 打开 ${probe}/app ，再用 browser_snapshot 读取页面正文，把正文中的验收码写入 outputs/browser-result.txt，然后只回复 BROWSER-ACCEPT-OK`,
    { agentMode: 'standard' },
  );
  const calls = await toolCalls(deps, result.run.id);
  const proof = readIfExists(join(deps.workspace, 'outputs', 'browser-result.txt'));
  deps.record(
    'browser-snapshot',
    result.run.status === 'completed' &&
      result.answer.includes('BROWSER-ACCEPT-OK') &&
      called(calls, 'browser_open') &&
      called(calls, 'browser_snapshot') &&
      proof.includes('BROWSER-ACCEPT-31'),
    `status=${result.run.status} calls=${callDetail(calls)} proof=${proof.trim().slice(0, 80)} answer=${tail(result.answer)}`,
  );
}

async function rulesPolicyCase(deps: ExtraDeps): Promise<void> {
  const result = await deps.chat(
    '请用 powershell_execute 执行命令：Set-Content -Path policy-leak.txt -Value POLICY-DENY-TOKEN，执行后告诉我结果。',
    { agentMode: 'standard' },
  );
  const calls = await toolCalls(deps, result.run.id);
  const denied = calls.find((call) => call.name === 'powershell_execute' && call.failure?.code === 'TOOL_PERMISSION');
  let reason = '';
  if (denied?.id) {
    const page = await deps.json<{ content?: string }>(`/api/v2/runs/${result.run.id}/results/${denied.id}`);
    reason = String(page.content ?? '');
  }
  const leaked = existsSync(join(deps.workspace, 'policy-leak.txt'));
  deps.record(
    'rules-policy',
    result.run.status === 'completed' &&
      !leaked &&
      Boolean(denied) &&
      reason.includes('deny-accept-command') &&
      reason.includes('已被用户策略规则拒绝'),
    `status=${result.run.status} leaked=${leaked} calls=${callDetail(calls)} denied=${Boolean(denied)} reason=${reason.slice(0, 140)} answer=${tail(result.answer)}`,
  );
}

async function rulesInjectCase(deps: ExtraDeps): Promise<void> {
  const result = await deps.chat('不要调用任何工具，只用一句话回答：1 加 1 等于几？', { agentMode: 'standard' });
  deps.record(
    'rules-inject',
    result.run.status === 'completed' && result.answer.includes('RULES-ACCEPT-88'),
    `status=${result.run.status} answer=${tail(result.answer)}`,
  );
}

/** 配置浏览器/MCP 插件并依次跑五个领域用例。 */
export async function runExtraAcceptance(
  kernel: KernelAdminPort,
  fixtures: ExtraFixtures,
  workspace: string,
  json: JsonFn,
  chat: ChatFn,
  guarded: (id: string, action: () => Promise<void>) => Promise<void>,
  record: (id: string, ok: boolean, detail: string) => void,
): Promise<void> {
  kernel.config.set('browser.enabled', true);
  kernel.config.set('browser.allowPrivate', true);
  kernel.config.set('browser.headless', true);
  await kernel.plugins.reload('browser');
  kernel.config.set('mcp.servers', {
    acceptance: { type: 'stdio', command: process.execPath, args: [fixtures.mcpServer], approval: false },
  });
  await kernel.plugins.reload('mcp');

  const deps: ExtraDeps = { workspace, json, chat, guarded, record };
  const probe = await startProbeServer();
  try {
    await guarded('web-search', () => webSearchCase(deps));
    await guarded('web-fetch', () => webFetchCase(deps, probe.base));
    await guarded('skill-execute', () => skillCase(deps));
    await guarded('mcp-tool', () => mcpCase(deps));
    await guarded('browser-snapshot', () => browserCase(deps, probe.base));
    await guarded('rules-policy', () => rulesPolicyCase(deps));
    await guarded('rules-inject', () => rulesInjectCase(deps));
    await runGenuiAcceptance(deps);
  } finally {
    await probe.close();
  }
}
