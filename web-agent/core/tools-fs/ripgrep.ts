import { spawn } from 'node:child_process';
import { runSandboxedProcess, type ProcessRunResult } from '../../sandbox/process-runner';

let rgAvailability: Promise<boolean> | null = null;
function hasRipgrep(): Promise<boolean> {
  if (rgAvailability === null) {
    rgAvailability = new Promise<boolean>((res) => {
      try {
        const p = spawn('rg', ['--version'], { windowsHide: true });
        p.on('error', () => res(false));
        p.on('close', (code) => res(code === 0));
        p.stdout.resume();
      } catch {
        res(false);
      }
    });
  }
  return rgAvailability;
}

export interface RgOut {
  matches: { file: string; line: number; text: string }[];
  files: string[];
  truncated: boolean;
}

type RgOpts = {
  pattern: string;
  literal?: boolean;
  ignoreCase?: boolean;
  glob?: string;
  path?: string;
  limit: number;
  accept?: (relativePath: string) => boolean;
};

function rgArgv(opts: RgOpts): string[] {
  const argv = ['--json', '--max-columns', '400', '--no-messages'];
  if (opts.ignoreCase) argv.push('-i');
  if (opts.literal) argv.push('-F');
  if (opts.glob) argv.push('--glob', opts.glob);
  argv.push('-e', opts.pattern, opts.path ?? '.');
  return argv;
}

/** 解析一行 ripgrep JSON；返回 true 表示已达到上限、应终止子进程。 */
function appendRgLine(line: string, opts: RgOpts, out: RgOut): boolean {
  try {
    const j = JSON.parse(line);
    if (j.type !== 'match') return false;
    const rel = String(j.data.path.text).split(/[\\/]/g).join('/');
    if (opts.accept && !opts.accept(rel)) return false;
    if (!out.files.includes(rel)) out.files.push(rel);
    out.matches.push({
      file: rel,
      line: Number(j.data.line_number) || 0,
      text: String(j.data.lines?.text ?? '')
        .replace(/\r?\n$/, '')
        .slice(0, 500),
    });
    if (out.matches.length < opts.limit) return false;
    out.truncated = true;
    return true;
  } catch {
    return false;
  }
}

function finishRg(
  code: number | null,
  out: RgOut,
  spawnError: Error | undefined,
  signal?: AbortSignal,
): { error?: Error; value?: RgOut | null } {
  if (signal?.aborted) return { error: signal.reason instanceof Error ? signal.reason : new Error('搜索已取消') };
  if (spawnError) return { value: null };
  if (out.truncated && code !== 0 && code !== 1) return { value: out };
  if (code === 1 && out.matches.length === 0) return { value: out };
  if (code === 0 || out.truncated || out.matches.length) return { value: out };
  return { value: null };
}

function finishRunRipgrep(res: ProcessRunResult, out: RgOut, signal?: AbortSignal): RgOut | null {
  if (signal?.aborted) throw signal.reason instanceof Error ? signal.reason : new Error('搜索已取消');
  if (res.timedOut) out.truncated = true;
  const code = res.earlyStopped ? 0 : res.code;
  const spawnErr = res.code === -1 && !res.earlyStopped && !res.timedOut ? new Error(res.stderr || 'rg failed') : undefined;
  return finishRg(code, out, spawnErr, signal).value ?? null;
}

export function runRipgrep(rootAbs: string, opts: RgOpts, signal?: AbortSignal): Promise<RgOut | null> {
  if (signal?.aborted) return Promise.reject(signal.reason instanceof Error ? signal.reason : new Error('搜索已取消'));
  const out: RgOut = { matches: [], files: [], truncated: false };
  return runSandboxedProcess({
    command: 'rg',
    argv: rgArgv(opts),
    cwd: rootAbs,
    timeoutMs: 20_000,
    signal,
    legacyEnv: () => process.env,
    onStdoutLine: (line) => {
      const trimmed = line.trim();
      if (!trimmed) return false;
      if (!appendRgLine(trimmed, opts, out)) return false;
      out.truncated = true;
      return true;
    },
  }).then(
    (res) => finishRunRipgrep(res, out, signal),
    () => {
      if (signal?.aborted) throw signal.reason instanceof Error ? signal.reason : new Error('搜索已取消');
      return null;
    },
  );
}

export async function searchWithRipgrep(
  rootAbs: string,
  opts: {
    pattern: string;
    glob?: string;
    ignoreCase?: boolean;
    literal?: boolean;
    limit: number;
    accept?: (relativePath: string) => boolean;
  },
  signal?: AbortSignal,
): Promise<unknown> {
  if (!(await hasRipgrep())) return null;
  const rg = await runRipgrep(rootAbs, { ...opts, accept: opts.accept }, signal);
  return rg ? { ...rg, scannedFiles: rg.files.length, engine: 'ripgrep' } : null;
}
