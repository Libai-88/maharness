import { spawn } from 'node:child_process';
import { dirname, join, resolve } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { MaharnessClient, runHeadless, type ApprovalDecision, type ApprovalRequest } from '../sdk';

interface CliArgs {
  command: 'exec' | 'run';
  message: string;
  model: string;
  provider: string;
  sessionId?: string;
  workspaceId?: string;
  agentMode?: 'minimal' | 'standard' | 'full';
  maxTurns?: number;
  budgetUsd?: number;
  interactive: boolean;
  url: string;
  json: boolean;
  spawn: boolean;
}

const USAGE = `用法: maharness exec --prompt "..." --model <model> --provider <provider> [选项]
选项: --session <id> --workspace <id> --agent-mode minimal|standard|full --max-turns <n> --budget <usd>
      --interactive/-i（终端内审批） --url <url> --json --no-spawn
别名: --message/-m/--prompt/-p 等价；--workspace-id 与 --workspace 等价。`;

function parseIntegerFlag(flag: string, value: string): number {
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < 1 || parsed > 500) throw new Error(`${flag} 必须是 1-500 的整数`);
  return parsed;
}

function parseBudgetFlag(value: string): number {
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed <= 0) throw new Error('--budget 必须是正数（美元）');
  return parsed;
}

function applyOption(args: CliArgs, flag: string, value: string): boolean {
  switch (flag) {
    case '--message':
    case '-m':
    case '--prompt':
    case '-p':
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
    case '--workspace':
      args.workspaceId = value;
      return true;
    case '--max-turns':
      args.maxTurns = parseIntegerFlag(flag, value);
      return true;
    case '--budget':
      args.budgetUsd = parseBudgetFlag(value);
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

const BOOLEAN_FLAGS = new Set(['--json', '--no-spawn', '--interactive', '-i']);

function applyBooleanFlag(args: CliArgs, flag: string): void {
  if (flag === '--json') args.json = true;
  else if (flag === '--no-spawn') args.spawn = false;
  else args.interactive = true;
}

export function parseCliArgs(argv: string[]): CliArgs {
  const command = argv[0];
  if (command !== 'exec' && command !== 'run') throw new Error(USAGE);
  const args: CliArgs = {
    command,
    message: '',
    model: '',
    provider: '',
    interactive: false,
    url: process.env.MAHARNESS_URL ?? 'http://localhost:3000',
    json: false,
    spawn: true,
  };
  for (let i = 1; i < argv.length; i++) {
    const flag = argv[i];
    if (BOOLEAN_FLAGS.has(flag)) {
      applyBooleanFlag(args, flag);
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
  if (args.interactive && args.json) throw new Error('--interactive 与 --json 不能同时使用');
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

/** 终端交互审批：只对当前审批请求读一行 y/N，默认拒绝（Enter 即拒绝）。 */
async function promptApproval(request: ApprovalRequest): Promise<ApprovalDecision> {
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try {
    const label = request.summary || request.name || '需要确认的操作';
    const answer = (await rl.question(`审批请求：${label}；允许执行？[y/N] `)).trim().toLowerCase();
    return answer === 'y' || answer === 'yes' ? 'approve' : 'deny';
  } finally {
    rl.close();
  }
}

function reportResult(result: Awaited<ReturnType<typeof runHeadless>>, args: CliArgs): void {
  if (args.json) {
    console.log(JSON.stringify({ type: 'result', result }));
    return;
  }
  console.log(`运行 ${result.runId} 状态：${result.status}`);
  if (result.answer) console.log(result.answer);
  if (result.error) console.error(result.error);
  if (!result.pendingApprovals.length) return;
  const hint = args.interactive ? '交互审批未完成' : '非交互模式不会自动批准（可加 --interactive 在终端审批）';
  console.log(`等待审批（${hint}）：${result.pendingApprovals.map((item) => item.id).join(', ')}`);
}

function exitCodeOf(status: string): number {
  if (status === 'completed') return 0;
  return status === 'waiting_approval' ? 2 : 1;
}

async function main(argv: string[]): Promise<number> {
  const args = parseCliArgs(argv);
  if (args.interactive && !(process.stdin.isTTY && process.stdout.isTTY)) {
    throw new Error('--interactive 需要交互式终端');
  }
  const url = await ensureServer(args.url, args.spawn);
  const client = new MaharnessClient({ baseUrl: url });
  const result = await runHeadless(client, {
    prompt: args.message,
    model: args.model,
    provider: args.provider,
    ...(args.sessionId ? { sessionId: args.sessionId } : {}),
    ...(args.workspaceId ? { workspaceId: args.workspaceId } : {}),
    ...(args.agentMode ? { agentMode: args.agentMode } : {}),
    ...(args.maxTurns !== undefined ? { maxTurns: args.maxTurns } : {}),
    ...(args.budgetUsd !== undefined ? { budgetUsd: args.budgetUsd, budgetPolicy: 'enforce' as const } : {}),
    ...(args.interactive ? { onApproval: promptApproval } : {}),
    onEvent: (event) => emitEvent(event, args.json),
  });
  reportResult(result, args);
  return exitCodeOf(result.status);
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
