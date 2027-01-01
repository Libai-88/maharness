/**
 * 预编译 sidecar 的运行时桥接：
 * - 内置插件直接从 scripts/dist/plugins/<id>/ 加载预编译入口，跳过每次启动的 tsx 转译；
 * - 用户自行安装的 TS 插件仍走同步加载钩子（扩展名解析 + 按需 esbuild 转换），保持原能力；
 * - 仅由 bundled sidecar 调用，源码/测试模式不启用，行为完全不变。
 */
import { createRequire } from 'node:module';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { basename, join, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { PluginLoader } from '../../kernel/plugin-loader';

const require = createRequire(import.meta.url);
let esbuildApi: typeof import('esbuild') | undefined;

function getEsbuild(): typeof import('esbuild') {
  if (!esbuildApi) esbuildApi = require('esbuild') as typeof import('esbuild');
  return esbuildApi;
}

function normalizeFileUrl(url: string): string {
  const parsed = new URL(url);
  parsed.search = '';
  parsed.hash = '';
  return fileURLToPath(parsed);
}

function resolveLocalFile(specifier: string, parentUrl: string | undefined): string | undefined {
  if (!specifier.startsWith('.') && !specifier.startsWith('/') && !specifier.startsWith('file:')) return undefined;
  let base: URL;
  try {
    base = parentUrl ? new URL(specifier, parentUrl) : new URL(specifier);
  } catch {
    return undefined;
  }
  const basePath = normalizeFileUrl(base.href);
  const candidates = [
    basePath,
    ...['.ts', '.tsx', '.mts', '.cts', '.mjs', '.js', '.json'].map((ext) => basePath + ext),
    ...['index.ts', 'index.tsx', 'index.mjs', 'index.js'].map((name) => join(basePath, name)),
  ];
  for (const candidate of candidates) {
    try {
      if (statSync(candidate).isFile()) return candidate;
    } catch {
      /* 尝试下一个候选 */
    }
  }
  return undefined;
}

function installTsHooks(compiledRoot: string): void {
  registerHooks({
    resolve(specifier, context, nextResolve) {
      try {
        return nextResolve(specifier, context);
      } catch (error) {
        const code = (error as { code?: string }).code;
        if (code !== 'ERR_MODULE_NOT_FOUND' && code !== 'ERR_UNSUPPORTED_DIR_IMPORT') throw error;
        const found = resolveLocalFile(specifier, context.parentURL);
        if (!found) throw error;
        return { url: pathToFileURL(found).href, shortCircuit: true };
      }
    },
    load(url, context, nextLoad) {
      if (!url.startsWith('file:')) return nextLoad(url, context);
      const file = normalizeFileUrl(url);
      if (!/\.(ts|tsx|mts|cts)$/.test(file)) return nextLoad(url, context);
      const source = readFileSync(file, 'utf8');
      if (resolve(file).startsWith(compiledRoot + sep)) {
        return { format: 'module', source, shortCircuit: true };
      }
      const loader = /\.tsx$/.test(file) ? 'tsx' : 'ts';
      const transformed = getEsbuild().transformSync(source, {
        loader,
        format: 'esm',
        target: 'node22',
        sourcefile: file,
      });
      return { format: 'module', source: transformed.code, shortCircuit: true };
    },
  });
}

let installed = false;

export function installCompiledPluginRuntime(): void {
  if (installed) return;
  installed = true;
  const serverRoot = resolve(fileURLToPath(new URL('../..', import.meta.url)));
  const compiledRoot = resolve(fileURLToPath(new URL('../../scripts/dist/plugins', import.meta.url)));
  const builtinRoots = [resolve(serverRoot, 'core') + sep, resolve(serverRoot, 'plugins') + sep];
  const proto = PluginLoader.prototype as unknown as {
    snapshotOf(dir: string): { hash: string; dir: string; skipped: boolean };
  };
  const originalSnapshotOf = proto.snapshotOf;
  proto.snapshotOf = function snapshotOfCompiled(dir: string) {
    const abs = resolve(dir);
    if (builtinRoots.some((prefix) => abs.startsWith(prefix))) {
      try {
        const manifest = JSON.parse(readFileSync(join(abs, 'plugin.json'), 'utf8')) as { id?: string; entry?: string };
        const compiledDir = join(compiledRoot, manifest.id ?? basename(abs));
        if (existsSync(join(compiledDir, 'index.mjs'))) {
          return { hash: 'compiled', dir: compiledDir, skipped: false };
        }
      } catch {
        /* 清单异常交给原加载路径报错 */
      }
    }
    return originalSnapshotOf.call(this, dir);
  };
  installTsHooks(compiledRoot);
}
