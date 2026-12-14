import { spawn } from 'node:child_process';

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

export function runRipgrep(rootAbs: string, opts: RgOpts, signal?: AbortSignal): Promise<RgOut | null> {
  return new Promise((resolveP, rejectP) => {
    if (signal?.aborted) {
      rejectP(signal.reason instanceof Error ? signal.reason : new Error('搜索已取消'));
      return;
    }
    let child: ReturnType<typeof spawn>;
    try {
      child = spawn('rg', rgArgv(opts), { cwd: rootAbs, windowsHide: true, signal });
    } catch {
      resolveP(null);
      return;
    }
    const stdout = child.stdout;
    if (!stdout) {
      resolveP(null);
      return;
    }
    let buf = '';
    let spawnError: Error | undefined;
    const out: RgOut = { matches: [], files: [], truncated: false };
    const timer = setTimeout(() => {
      out.truncated = true;
      child.kill();
    }, 20_000);
    stdout.on('data', (d: Buffer) => {
      buf += d.toString('utf8');
      let nl = buf.indexOf('\n');
      while (nl >= 0) {
        const line = buf.slice(0, nl).trim();
        buf = buf.slice(nl + 1);
        nl = buf.indexOf('\n');
        if (!line) continue;
        if (appendRgLine(line, opts, out)) {
          try {
            child.kill();
          } catch {
            /* 忽略 */
          }
        }
      }
    });
    child.on('error', (err) => {
      spawnError = err;
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      const result = finishRg(code, out, spawnError, signal);
      if (result.error) rejectP(result.error);
      else resolveP(result.value ?? null);
    });
  });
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
