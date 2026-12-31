import { mkdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { isAbsolute, join, relative, resolve } from 'node:path';
import { mkdtemp } from 'node:fs/promises';
import { buildProcessEnv } from './plugin-process';

const execFileAsync = promisify(execFile);
const projectRoot = fileURLToPath(new URL('../', import.meta.url));

export interface PluginTrialInput {
  id: string;
  manifest: Record<string, unknown>;
  source: string;
  files?: Record<string, string>;
  dependencies?: { manifest: Record<string, unknown>; files: Record<string, string> }[];
  timeoutMs?: number;
}

export interface PluginTrialResult {
  ok: boolean;
  state?: string;
  caps?: string[];
  registered?: { kind: string; name: string }[];
  error?: string;
}

/** 在临时项目根和独立 Node 进程中启动一次插件，结束后删除全部试运行文件。 */
export async function runPluginTrial(input: PluginTrialInput): Promise<PluginTrialResult> {
  assertPluginId(input.id);
  const root = await mkdtemp(join(projectRoot, '.plugin-trial-'));
  const plugins = join(root, 'plugins');
  const core = join(root, 'core');
  const pluginDir = join(plugins, input.id);
  try {
    mkdirSync(pluginDir, { recursive: true });
    mkdirSync(core, { recursive: true });
    symlinkSync(join(projectRoot, 'kernel'), join(root, 'kernel'), 'junction');
    writeFileSync(join(pluginDir, 'plugin.json'), JSON.stringify({ ...input.manifest, enabled: true }, null, 2), 'utf8');
    writeFileSync(join(pluginDir, 'index.ts'), input.source, 'utf8');
    const allowedDependencies = [
      ...new Set(
        [input.manifest, ...(input.dependencies ?? []).map((item) => item.manifest)].flatMap(
          (manifest) => (manifest.permissions as { dependencies?: string[] } | undefined)?.dependencies ?? [],
        ),
      ),
    ];
    writeFileSync(join(root, 'config.json'), JSON.stringify({ plugins: { allowedDependencies } }));
    for (const [name, content] of Object.entries(input.files ?? {})) {
      const file = pluginFilePath(pluginDir, name);
      mkdirSync(join(file, '..'), { recursive: true });
      writeFileSync(file, content);
    }
    for (const dependency of input.dependencies ?? []) {
      assertPluginId(dependency.manifest.id);
      const dir = join(plugins, dependency.manifest.id);
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, 'plugin.json'), JSON.stringify({ ...dependency.manifest, enabled: true, lazy: false }));
      for (const [name, content] of Object.entries(dependency.files)) {
        const file = pluginFilePath(dir, name);
        mkdirSync(join(file, '..'), { recursive: true });
        writeFileSync(file, content);
      }
    }
    const { stdout } = await execFileAsync(
      process.execPath,
      ['--import', 'tsx', join(projectRoot, 'scripts', 'plugin-trial-runner.mjs'), root],
      {
        cwd: projectRoot,
        timeout: input.timeoutMs ?? 5_000,
        windowsHide: true,
        maxBuffer: 256 * 1024,
        env: buildProcessEnv(process.env, { MH_TRIAL_ID: input.id }),
      },
    );
    return JSON.parse(stdout.trim()) as PluginTrialResult;
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  } finally {
    try {
      rmSync(root, { recursive: true, force: true });
    } catch {
      /* 子进程退出后再由系统清理 */
    }
  }
}

export function pluginFilePath(directory: string, name: string): string {
  const path = resolve(directory, name);
  const rel = relative(directory, path);
  if (!name || name.includes('\\') || name.includes(':') || isAbsolute(name) || !rel || rel.startsWith('..') || rel === 'plugin.json')
    throw new Error('PLUGIN_FILE_PATH');
  return path;
}

export function assertPluginId(id: unknown): asserts id is string {
  if (typeof id !== 'string' || !/^[a-z0-9][a-z0-9-]{0,31}$/.test(id)) throw new Error('PLUGIN_ID_INVALID');
}
