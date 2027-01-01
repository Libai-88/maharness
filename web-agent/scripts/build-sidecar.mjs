/**
 * scripts/build-sidecar.mjs —— 生产 sidecar 预编译入口。
 *
 * 桌面端直接运行 Node 预编译产物，不再经过 tsx 逐文件转译：
 * - 主入口与全部内置插件作为同一张 esbuild splitting 图输出，共享 chunk 保证模块单例；
 * - 内置插件入口落到 scripts/dist/plugins/<id>/index.mjs，并生成同名清单入口 shim，
 *   bundled 运行时由 compiled-plugins 钩子直接加载；
 * - npm 包保持 external（原生模块 / wasm / 动态资源不打包）；本地 TS 内联；
 * - import.meta.url 在打包时重写回原始源文件位置，保留迁移 / 技能包 / worker 路径语义。
 */
import { build } from 'esbuild';
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
const outDir = path.join(root, 'scripts', 'dist');

function relativeSource(pathname) {
  return path.relative(root, pathname).split(path.sep).join('/');
}

function rewriteImportMetaUrl(contents, rel) {
  if (!contents.includes('import.meta.url')) return contents;
  return contents.replaceAll('import.meta.url', `new URL(${JSON.stringify(rel)}, __MAHARNESS_ROOT_URL__).href`);
}

function bundlePlugin() {
  return {
    name: 'maharness-local-bundle',
    setup(buildApi) {
      buildApi.onLoad({ filter: /\.ts$/ }, async (args) => {
        const rel = relativeSource(args.path);
        if (rel.startsWith('node_modules/') || rel.startsWith('data/') || rel.includes('/tests/')) return undefined;
        let contents = readFileSync(args.path, 'utf8');
        if (rel === 'kernel/plugin-process.ts') {
          contents = contents.replace(
            "new URL('./plugin-process-host.ts', import.meta.url)",
            "new URL('../scripts/dist/plugin-process-host.mjs', import.meta.url)",
          );
        }
        if (rel === 'server/store/snapshot-index-async.ts') {
          contents = contents.replace(
            "new URL('./snapshot-index-worker.ts', import.meta.url)",
            "new URL('../../scripts/dist/snapshot-index-worker.mjs', import.meta.url)",
          );
        }
        contents = rewriteImportMetaUrl(contents, rel);
        return { contents, loader: 'ts', resolveDir: path.dirname(args.path) };
      });
    },
  };
}

function collectPlugins() {
  const entries = {};
  const plugins = [];
  for (const area of ['core', 'plugins']) {
    const areaDir = path.join(root, area);
    if (!existsSync(areaDir)) continue;
    for (const entry of readdirSync(areaDir, { withFileTypes: true })) {
      if (!entry.isDirectory() || entry.name === 'tests') continue;
      const manifestPath = path.join(areaDir, entry.name, 'plugin.json');
      if (!existsSync(manifestPath)) continue;
      let manifest;
      try {
        manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
      } catch {
        continue;
      }
      if (!manifest?.id || !manifest?.entry) continue;
      const entryFile = path.join(areaDir, entry.name, manifest.entry);
      if (!existsSync(entryFile)) continue;
      entries[`plugins/${manifest.id}/index`] = relativeSource(entryFile);
      plugins.push({ id: manifest.id, entry: manifest.entry });
    }
  }
  return { entries, plugins };
}

if (existsSync(outDir)) rmSync(outDir, { recursive: true, force: true });
mkdirSync(outDir, { recursive: true });

const pluginSet = collectPlugins();
const rootUrlBanner = [
  'const __MH_URL = import.meta.url;',
  "const __MH_DIST = __MH_URL.lastIndexOf('/scripts/dist/');",
  'const __MAHARNESS_ROOT_URL__ = __MH_DIST >= 0 ? __MH_URL.slice(0, __MH_DIST + 1) : __MH_URL;',
].join('\n');
const mainBanner = ["process.env.MAHARNESS_BUNDLED_SIDECAR = '1';", rootUrlBanner].join('\n');
const hostBanner = ["import { register as __mhRegisterTsx } from 'tsx/esm/api';", '__mhRegisterTsx();', rootUrlBanner].join('\n');

await build({
  absWorkingDir: root,
  entryPoints: {
    'desktop-sidecar': 'scripts/desktop-sidecar.ts',
    ...pluginSet.entries,
  },
  outdir: outDir,
  entryNames: '[dir]/[name]',
  chunkNames: 'chunks/[name]-[hash]',
  bundle: true,
  splitting: true,
  platform: 'node',
  format: 'esm',
  target: 'node22',
  outExtension: { '.js': '.mjs' },
  packages: 'external',
  legalComments: 'none',
  logLevel: 'warning',
  banner: { js: mainBanner },
  plugins: [bundlePlugin()],
});

for (const plugin of pluginSet.plugins) {
  const compiledDir = path.join(outDir, 'plugins', plugin.id);
  const compiledEntry = path.join(compiledDir, 'index.mjs');
  if (!existsSync(compiledEntry)) continue;
  const shimName = plugin.entry.endsWith('.ts') ? plugin.entry : 'index.ts';
  writeFileSync(path.join(compiledDir, shimName), "export { default } from './index.mjs';\n");
}

await build({
  absWorkingDir: root,
  entryPoints: ['kernel/plugin-process-host.ts'],
  outfile: path.join(outDir, 'plugin-process-host.mjs'),
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node22',
  packages: 'external',
  legalComments: 'none',
  logLevel: 'warning',
  banner: { js: hostBanner },
  plugins: [bundlePlugin()],
});

await build({
  absWorkingDir: root,
  entryPoints: ['server/store/snapshot-index-worker.ts'],
  outfile: path.join(outDir, 'snapshot-index-worker.mjs'),
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node22',
  packages: 'external',
  legalComments: 'none',
  logLevel: 'warning',
  banner: { js: rootUrlBanner },
  plugins: [bundlePlugin()],
});

function directorySize(dir) {
  let total = 0;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    total += entry.isDirectory() ? directorySize(full) : readFileSync(full).length;
  }
  return total;
}

console.log(
  `[build:sidecar] desktop-sidecar=${(readFileSync(path.join(outDir, 'desktop-sidecar.mjs')).length / 1024).toFixed(1)}KB plugins=${pluginSet.plugins.length} total=${(directorySize(outDir) / 1024).toFixed(1)}KB`,
);
