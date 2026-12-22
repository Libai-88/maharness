import { spawn, spawnSync } from 'node:child_process';

export interface BaselineCommandResult {
  exitCode: number | null;
  timedOut: boolean;
  elapsedMs: number;
  stdout: string;
  stderr: string;
  error?: string;
}

const OUTPUT_LIMIT = 64 * 1024;

function killTree(child: ReturnType<typeof spawn>): void {
  if (!child.pid) return;
  if (process.platform === 'win32') {
    spawnSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
    return;
  }
  child.kill('SIGKILL');
}

/**
 * 运行外部基线 harness：命令在任务工作区作为 cwd 执行，
 * 通过环境变量得到 OUTCOME_PROMPT / OUTCOME_TASK_ID / OUTCOME_WORKSPACE。
 * 退出码 0 视为命令成功；产物仍由题目 checks 判定。
 */
export function runBaselineCommand(
  command: string,
  workspace: string,
  taskId: string,
  prompt: string,
  timeoutMs: number,
  extraEnv: Record<string, string> = {},
): Promise<BaselineCommandResult> {
  return new Promise((resolve) => {
    const started = Date.now();
    let stdout = '';
    let stderr = '';
    let settled = false;
    let timedOut = false;
    const finish = (result: Omit<BaselineCommandResult, 'elapsedMs' | 'stdout' | 'stderr'> & { stdout?: string; stderr?: string }) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ ...result, elapsedMs: Date.now() - started, stdout, stderr });
    };
    const child = spawn(command, {
      cwd: workspace,
      shell: true,
      env: { ...process.env, ...extraEnv, OUTCOME_PROMPT: prompt, OUTCOME_TASK_ID: taskId, OUTCOME_WORKSPACE: workspace },
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    child.stdout?.on('data', (chunk: Buffer) => {
      stdout = (stdout + chunk.toString()).slice(-OUTPUT_LIMIT);
    });
    child.stderr?.on('data', (chunk: Buffer) => {
      stderr = (stderr + chunk.toString()).slice(-OUTPUT_LIMIT);
    });
    const timer = setTimeout(
      () => {
        timedOut = true;
        killTree(child);
      },
      Math.max(1000, timeoutMs),
    );
    child.on('error', (error) => finish({ exitCode: null, timedOut, error: error.message }));
    child.on('close', (code) => finish({ exitCode: code, timedOut }));
  });
}
