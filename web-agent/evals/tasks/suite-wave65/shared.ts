/**
 * suite-wave65/shared.ts —— Wave 6.5 ≥60 题任务包公共工具（纯机器判分，禁止 LLM judge）
 */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { Check } from '../types';

export function put(workspace: string, rel: string, content: string | Buffer): void {
  const p = join(workspace, rel);
  mkdirSync(dirname(p), { recursive: true });
  writeFileSync(p, content);
}

export function readText(workspace: string, rel: string): string {
  return readFileSync(join(workspace, rel), 'utf8');
}

export function readJson<T = any>(workspace: string, rel: string): T {
  return JSON.parse(readText(workspace, rel)) as T;
}

export function tryJson<T = any>(workspace: string, rel: string): T | null {
  try {
    return readJson<T>(workspace, rel);
  } catch {
    return null;
  }
}

export function eqDeep(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

export function walkFiles(dir: string, base = dir): string[] {
  if (!existsSync(dir)) return [];
  const out: string[] = [];
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, e.name);
    if (e.isDirectory()) out.push(...walkFiles(full, base));
    else
      out.push(
        full
          .slice(base.length)
          .replace(/^[\\/]/, '')
          .replace(/\\/g, '/'),
      );
  }
  return out.sort();
}

/** 用隔离 node 子进程加载工作区模块并执行测试表达式，超时 8s 防死循环。 */
export function runNodeCheck(workspace: string, script: string): boolean {
  try {
    execFileSync(process.execPath, ['-e', script], {
      cwd: workspace,
      timeout: 8000,
      stdio: ['ignore', 'pipe', 'pipe'],
      maxBuffer: 1024 * 1024,
    });
    return true;
  } catch {
    return false;
  }
}

export function codeCheck(workspace: string, testBody: string, label = 'src/solution.cjs 全部测试断言通过'): Check {
  const script = `const assert = require('node:assert/strict');\nconst mod = require(process.cwd() + '/src/solution.cjs');\n(async () => {\n${testBody}\n})().catch(e => { console.error(e); process.exit(1); });\n`;
  return { name: label, passed: runNodeCheck(workspace, script) };
}

/** 确定性伪随机序列（仅用于测试数据填充干扰项，保证每次运行字节一致）。 */
export function seededInts(seed: number, count: number, max: number): number[] {
  let s = seed >>> 0;
  const out: number[] = [];
  for (let i = 0; i < count; i++) {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    out.push(s % max);
  }
  return out;
}
