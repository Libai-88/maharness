import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const execute = promisify(execFile);

/** 以固定参数执行 git，失败时带上尾部 stderr，便于工具返回可读错误。 */
export async function runGit(cwd: string, args: string[]): Promise<string> {
  try {
    const result = await execute('git', ['-c', 'core.quotepath=false', ...args], {
      cwd,
      windowsHide: true,
      maxBuffer: 32 * 1024 * 1024,
    });
    return result.stdout;
  } catch (error) {
    const detail = error as Error & { stderr?: string; stdout?: string };
    const text = (detail.stderr || detail.stdout || detail.message || '').trim().slice(0, 300);
    throw new Error(`git ${args[0] ?? ''} 失败：${text}`);
  }
}

/** 路径为空或不是 Git 仓库时返回 undefined，由调用方决定降级或拒绝。 */
export async function tryGit(cwd: string, args: string[]): Promise<string | undefined> {
  try {
    return await runGit(cwd, args);
  } catch {
    return undefined;
  }
}
