/**
 * core/tools-fs/path-hints.ts —— 路径不存在时的可操作错误提示。
 *
 * 只列沙箱根内、非隐藏的最近条目，不读文件内容，不越界。
 */
import { existsSync, readdirSync, statSync } from 'node:fs';
import { basename, dirname, relative, resolve, sep } from 'node:path';

function withinRoot(rootAbs: string, target: string): boolean {
  const prefix = rootAbs.endsWith(sep) ? rootAbs : `${rootAbs}${sep}`;
  return target === rootAbs || target.startsWith(prefix);
}

function editDistance(a: string, b: string): number {
  let previous = Array.from({ length: b.length + 1 }, (_, index) => index);
  for (let i = 1; i <= a.length; i++) {
    const current = [i];
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      current[j] = Math.min((previous[j] ?? 0) + 1, (current[j - 1] ?? 0) + 1, (previous[j - 1] ?? 0) + cost);
    }
    previous = current;
  }
  return previous[b.length] ?? Math.max(a.length, b.length);
}

function similarNames(base: string, names: string[]): string[] {
  const target = base.toLowerCase();
  if (!target) return names.slice(0, 3);
  return names
    .map((name) => {
      const candidate = name.toLowerCase();
      const distance = candidate.includes(target) || target.includes(candidate) ? 0 : editDistance(target, candidate);
      return { name, distance };
    })
    .sort((a, b) => a.distance - b.distance || a.name.localeCompare(b.name))
    .slice(0, 3)
    .map((item) => item.name);
}

function nearestExistingDir(targetAbs: string, rootAbs: string): string | undefined {
  let dir = dirname(targetAbs);
  while (withinRoot(rootAbs, dir)) {
    if (existsSync(dir)) {
      try {
        if (statSync(dir).isDirectory()) return dir;
      } catch {
        return undefined;
      }
    }
    if (dir === rootAbs) break;
    dir = dirname(dir);
  }
  return undefined;
}

function candidateNames(targetAbs: string, rootAbs: string): string[] {
  const dir = nearestExistingDir(targetAbs, rootAbs);
  if (!dir) return [];
  try {
    const names = readdirSync(dir, { withFileTypes: true })
      .filter((entry) => !entry.name.startsWith('.'))
      .map((entry) => entry.name);
    return similarNames(basename(targetAbs), names).map((name) => relative(rootAbs, resolve(dir, name)) || name);
  } catch {
    return [];
  }
}

/** 文件/目录不存在：附沙箱根、3 个相近条目和查看入口。 */
export function missingPathMessage(kind: '文件' | '目录', targetAbs: string, sandboxRoot: string): string {
  const rootAbs = resolve(sandboxRoot);
  const rel = relative(rootAbs, targetAbs) || '.';
  const candidates = candidateNames(targetAbs, rootAbs);
  const nearby = candidates.length ? `；相近条目: ${candidates.map((name) => `"${name}"`).join('、')}` : '';
  return `${kind}不存在: ${rel}（沙箱根: ${rootAbs}${nearby}；可用 list_dir 查看 "."）`;
}
