/**
 * server/skills-import.ts —— 本机技能文件夹导入的配额、取消与安全复制。
 *
 * 路由只做参数/错误映射；这里负责真实路径、frontmatter、staging 和 symlink 拒绝。
 */
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync } from 'node:fs';
import { copyFile, lstat, mkdir, readdir } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { fmString, parseFrontMatter } from '../kernel/frontmatter';

const DEFAULT_MAX_FILES = 2_000;
const DEFAULT_MAX_BYTES = 20 * 1024 * 1024;

export class SkillImportLimitError extends Error {
  readonly status = 413;
}

function importLimit(name: string, fallback: number): number {
  const value = Number(process.env[name]);
  return Number.isFinite(value) && value > 0 ? Math.floor(value) : fallback;
}

interface ImportStats {
  files: number;
  bytes: number;
}

function assertImportBudget(stats: ImportStats, maxFiles: number, maxBytes: number): void {
  if (stats.files > maxFiles) throw new SkillImportLimitError(`技能文件数超过导入上限（${maxFiles} 个）`);
  if (stats.bytes > maxBytes) throw new SkillImportLimitError(`技能目录超过导入上限（${maxBytes} 字节）`);
}

/** 异步复制并检查取消信号；symlink / 特殊文件一律拒绝，不跟随。 */
async function copySkillTree(
  src: string,
  dest: string,
  signal: AbortSignal,
  stats: ImportStats,
  maxFiles: number,
  maxBytes: number,
): Promise<void> {
  if (signal.aborted) throw new Error('技能导入已取消');
  const entries = await readdir(src, { withFileTypes: true });
  await mkdir(dest, { recursive: true });
  for (const entry of entries) {
    if (signal.aborted) throw new Error('技能导入已取消');
    const from = join(src, entry.name);
    const to = join(dest, entry.name);
    const info = await lstat(from);
    if (info.isSymbolicLink()) throw new Error('技能文件夹必须由普通文件和目录组成');
    if (info.isDirectory()) {
      await copySkillTree(from, to, signal, stats, maxFiles, maxBytes);
      continue;
    }
    if (!info.isFile()) throw new Error('技能文件夹必须由普通文件和目录组成');
    stats.files += 1;
    stats.bytes += info.size;
    assertImportBudget(stats, maxFiles, maxBytes);
    await copyFile(from, to);
  }
}

export interface SkillImportOptions {
  sourcePath: string;
  userSkillsDir: string;
  dataDir: string;
  signal: AbortSignal;
  reviewStaging?: (stagingSkillDir: string) => void;
}

export interface SkillImportResult {
  name: string;
  files: number;
  bytes: number;
}

/** 先 staging 再 rename；失败/取消时清理 staging，不留半成品。 */
export async function importSkillFolder(opts: SkillImportOptions): Promise<SkillImportResult> {
  let staging: string | undefined;
  try {
    if (lstatSync(opts.sourcePath).isSymbolicLink()) throw new Error('技能文件夹不能是符号链接');
    const source = realpathSync(opts.sourcePath);
    const guide = join(source, 'SKILL.md');
    if (!lstatSync(guide).isFile()) throw new Error('文件夹必须包含 SKILL.md');
    const name = fmString(parseFrontMatter(readFileSync(guide, 'utf8')).data, 'name') || basename(source);
    if (!/^[a-zA-Z0-9_-]+$/.test(name)) throw new Error('技能名称仅支持字母、数字、连字符和下划线');
    const destination = join(opts.userSkillsDir, name);
    const collision =
      existsSync(destination) ||
      (existsSync(opts.userSkillsDir) && readdirSync(opts.userSkillsDir).some((entry) => entry.toLowerCase() === name.toLowerCase()));
    if (collision) throw new Error(`技能已安装: ${name}`);
    mkdirSync(opts.userSkillsDir, { recursive: true });
    staging = mkdtempSync(join(opts.dataDir, 'skill-import-'));
    const stats: ImportStats = { files: 0, bytes: 0 };
    await copySkillTree(
      source,
      join(staging, name),
      opts.signal,
      stats,
      importLimit('MAHARNESS_SKILL_IMPORT_MAX_FILES', DEFAULT_MAX_FILES),
      importLimit('MAHARNESS_SKILL_IMPORT_MAX_BYTES', DEFAULT_MAX_BYTES),
    );
    opts.reviewStaging?.(join(staging, name));
    renameSync(join(staging, name), destination);
    return { name, files: stats.files, bytes: stats.bytes };
  } finally {
    if (staging) rmSync(staging, { recursive: true, force: true });
  }
}
