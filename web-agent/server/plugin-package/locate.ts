/**
 * server/plugin-package/locate.ts —— 包内插件目录定位（package.json maharness.pluginDir 优先，防路径越界）
 */
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join, relative, resolve, sep } from 'node:path';

function safeJoinInside(root: string, rel: string): string {
  const rootAbs = resolve(root);
  const target = resolve(rootAbs, rel);
  if (target !== rootAbs && !target.startsWith(rootAbs + sep)) throw new Error(`pluginDir 越出包目录: ${rel}`);
  return target;
}

function isCandidateDir(name: string): boolean {
  return name !== 'node_modules' && !name.startsWith('.');
}

function findPluginJsonDirs(root: string, depth: number): string[] {
  if (depth > 3 || !existsSync(root)) return [];
  const out: string[] = [];
  for (const e of readdirSync(root, { withFileTypes: true })) {
    if (!e.isDirectory() || !isCandidateDir(e.name)) continue;
    const full = join(root, e.name);
    if (existsSync(join(full, 'plugin.json'))) out.push(full);
    else out.push(...findPluginJsonDirs(full, depth + 1));
  }
  return out;
}

/** 定位插件目录：优先 package.json 的 `maharness.pluginDir`，其次包根 plugin.json，再兜底唯一子目录。 */
export function locatePluginDir(unpackRoot: string): string {
  const pkgFile = join(unpackRoot, 'package.json');
  if (existsSync(pkgFile)) {
    const pkg = JSON.parse(readFileSync(pkgFile, 'utf8')) as { maharness?: { pluginDir?: unknown } };
    const declared = pkg.maharness?.pluginDir;
    if (typeof declared === 'string' && declared.trim()) {
      const dir = safeJoinInside(unpackRoot, declared.trim());
      if (!existsSync(join(dir, 'plugin.json'))) throw new Error(`package.json maharness.pluginDir="${declared}" 下无 plugin.json`);
      return dir;
    }
  }
  if (existsSync(join(unpackRoot, 'plugin.json'))) return unpackRoot;
  const candidates = findPluginJsonDirs(unpackRoot, 0);
  if (candidates.length === 1) return candidates[0];
  throw new Error(
    candidates.length === 0
      ? '包内未找到 plugin.json 或 maharness.pluginDir 声明'
      : `包内发现多个插件目录，请在 package.json 声明 maharness.pluginDir: ${candidates.join(', ')}`,
  );
}

export function pluginRelativeDir(unpackRoot: string, pluginAbsDir: string): string {
  return relative(unpackRoot, pluginAbsDir) || '.';
}
