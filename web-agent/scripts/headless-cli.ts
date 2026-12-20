import { spawn } from 'node:child_process';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { MaharnessClient, runHeadless } from '../sdk';

interface CliArgs {
  command: 'exec' | 'run';
  message: string;
  model: string;
  provider: string;
  sessionId?: string;
  workspaceId?: string;
  agentMode?: 'minimal' | 'standard' | 'full';
  url: string;
  json: boolean;
  spawn: boolean;
}

const USAGE = `用法: maharness exec --message "..." --model <model> --provider <provider> [选项]
选项: --session <id> --workspace-id <id> --agent-mode minimal|standard|full --url <url> --json --no-spawn`;

function applyOption(args: CliArgs, flag: string, value: string): boolean {
  switch (flag) {
    case '--message':
    case '-m':
      args.message = value;
      return true;
    case '--model':
      args.model = value;
      return true;
    case '--provider':
      args.provider = value;
      return true;
    case '--session':
      args.sessionId = value;
      return true;
    case '--workspace-id':
      args.workspaceId = value;
      return true;
    case '--url':
      args.url = value;
      return true;
    case '--agent-mode':
      args.agentMode = value as CliArgs['agentMode'];
      return true;
    default:
      return false;
  }
}

export function parseCliArgs(argv: string[]): CliArgs {
  const command = argv[0];
  if (command !== 'exec' && command !== 'run') throw new Error(USAGE);
  const args: CliArgs = {
    command,
    message: '',
    model: '',
    provider: '',
    url: process.env.MAHARNESS_URL ?? 'http://localhost:3000',
    json: false,
    spawn: true,
  };
  for (let i = 1; i < argv.length; i++) {
    const flag = argv[i];
    if (flag === '--json' || flag === '--no-spawn') {
      if (flag === '--json') args.json = true;
      else args.spawn = false;
      continue;
    }
    const value = argv[i + 1];
    if (value === undefined) throw new Error(`${flag} 缺少参数值`);
    if (!applyOption(args, flag, value)) throw new Error(`未知选项 ${flag}\n${USAGE}`);
    i++;
  }
  if (!args.message.trim() || !args.model.trim() || !args.provider.trim()) throw new Error(USAGE);
  if (args.agentMode && !['minimal', 'standard', 'full'].includes(args.agentMode)) {
    throw new Error('--agent-mode 仅支持 minimal / standard / full');
  }
  return args;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolveSleep) => setTimeout(resolveSleep, ms));
}

function stopProcess(child: ReturnType<typeof spawn>): void {
  if (!child.pid) return;
  if (process.platform === 'win32') spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
  else child.kill('SIGTERM');
}

async function ensureServer(url: string, allowSpawn: boolean): Promise<string> {
  const client = new MaharnessClient({ baseUrl: url });
  try {
    await client.capabilities();
    return url;
  } catch (error) {
    if (!allowSpawn) throw error;
  }
  const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
  const port = new URL(url).port || '80';
  const child = spawn(process.execPath, [join(root, 'bin', 'maharness.js')], {
    cwd: root,
    env: { ...process.env, PORT: port, MAHARNESS_NO_OPEN: '1' },
    stdio: 'ignore',
    windowsHide: true,
  });
  for (let attempt = 0; attempt < 80; attempt++) {
    await sleep(250);
    if (child.exitCode !== null) throw new Error(`本地服务启动失败（退出码 ${child.exitCode}）`);
    try {
      await client.capabilities();
      child.unref();
      return url;
    } catch {
      /* 继续等待健康检查 */
    }
  }
  stopProcess(child);
  throw new Error('本地服务启动超时');
}

function emitEvent(event: { seq: number; type: string; data: Record<string, unknown> }, json: boolean): void {
  if (json) {
    console.log(JSON.stringify({ type: 'event', event }));
    return;
  }
  if (event.type === 'approval_required' || event.type === 'error' || event.type === 'state') {
    console.log(`[${event.seq}] ${event.type} ${typeof event.data.status === 'string' ? event.data.status : ''}`.trim());
  }
}

async function main(argv: string[]): Promise<number> {
  const args = parseCliArgs(argv);
  const url = await ensureServer(args.url, args.spawn);
  const client = new MaharnessClient({ baseUrl: url });
  const result = await runHeadless(client, {
    prompt: args.message,
    model: args.model,
    provider: args.provider,
    ...(args.sessionId ? { sessionId: args.sessionId } : {}),
    ...(args.workspaceId ? { workspaceId: args.workspaceId } : {}),
    ...(args.agentMode ? { agentMode: args.agentMode } : {}),
    onEvent: (event) => emitEvent(event, args.json),
  });
  if (args.json) console.log(JSON.stringify({ type: 'result', result }));
  else {
    console.log(`运行 ${result.runId} 状态：${result.status}`);
    if (result.answer) console.log(result.answer);
    if (result.error) console.error(result.error);
    if (result.pendingApprovals.length) {
      console.log(`等待审批（非交互模式不会自动批准）：${result.pendingApprovals.map((item) => item.id).join(', ')}`);
    }
  }
  return result.status === 'completed' ? 0 : result.status === 'waiting_approval' ? 2 : 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main(process.argv.slice(2))
    .then((code) => {
      process.exitCode = code;
    })
    .catch((error: unknown) => {
      console.error(error instanceof Error ? error.message : String(error));
      process.exitCode = 1;
    });
}
