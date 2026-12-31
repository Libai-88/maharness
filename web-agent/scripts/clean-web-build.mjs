/**
 * Web 端构建前清理：固定唯一产物目录 web-agent/ui/dist。
 * 同时清掉该目录下可能残留的历史旧产物命名（dist_old* / dist-old* / dist_ssr），
 * 绝不触碰仓库根 dist/（那里存放 benchmarks 基准包，不是 Web 构建目录）。
 */
import { existsSync, readdirSync, rmSync } from 'node:fs';
import path from 'node:path';

const uiRoot = path.resolve(import.meta.dirname, '..', 'ui');
if (!existsSync(uiRoot)) {
  throw new Error(`找不到 Web UI 目录: ${uiRoot}`);
}

const stalePattern = /^(dist|dist_old.*|dist-old.*|dist_ssr|dist-ssr)$/i;
const removed = [];
for (const name of readdirSync(uiRoot)) {
  if (!stalePattern.test(name)) continue;
  const target = path.resolve(uiRoot, name);
  if (!target.startsWith(uiRoot + path.sep)) {
    throw new Error(`拒绝清理越界目录: ${target}`);
  }
  rmSync(target, { recursive: true, force: true });
  removed.push(path.relative(process.cwd(), target));
}

const outDir = path.join(uiRoot, 'dist');
console.log(
  removed.length > 0
    ? `[clean:web] 已清理旧 Web 产物: ${removed.join(', ')}`
    : `[clean:web] 未发现旧 Web 产物；构建输出固定为 ${path.relative(process.cwd(), outDir)}`,
);
