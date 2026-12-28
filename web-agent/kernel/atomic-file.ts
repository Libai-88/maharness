// biome-ignore-all format: keep kernel line budget compact
import * as fs from 'node:fs';
import { createHash, randomUUID } from 'node:crypto';
import { basename, dirname, join } from 'node:path';

export interface AtomicWriteOptions {
  /** Fault-injection seam after the complete temp file is flushed and before commit. */
  beforeRename?: (tempPath: string, targetPath: string) => void;
  /** Expected content revision; checked again immediately before the atomic rename. */
  expectedRevision?: string;
  /** 测试缝：注入跨卷 EXDEV 等 rename 失败，验证 copy+unlink 回退路径。 */
  renameImpl?: (tempPath: string, targetPath: string) => void;
}

export class ConcurrentWriteError extends Error {
  readonly code = 'concurrent_write';
  constructor(
    readonly targetPath: string,
    readonly expectedRevision: string,
    readonly actualRevision: string,
  ) {
    super(`目标文件已被其他进程修改：${targetPath}`);
    this.name = 'ConcurrentWriteError';
  }
}

export function fileRevisionSync(targetPath: string): string {
  if (!fs.existsSync(targetPath)) return 'missing';
  let bytes: Buffer;
  try {
    bytes = fs.readFileSync(targetPath);
  } catch {
    if (!fs.existsSync(targetPath)) return 'missing';
    throw new Error(`无法读取目标文件版本：${targetPath}`);
  }
  return `sha256:${createHash('sha256').update(bytes).digest('hex')}`;
}

export function atomicWriteFileSync(targetPath: string, content: string, options: AtomicWriteOptions = {}): void {
  const parent = dirname(targetPath);
  fs.mkdirSync(parent, { recursive: true });
  const tempPath = join(parent, `.${basename(targetPath)}.${process.pid}.${randomUUID()}.tmp`);
  const mode = fs.existsSync(targetPath) ? fs.statSync(targetPath).mode & 0o777 : 0o600;
  let fd: number | undefined;
  try {
    fd = fs.openSync(tempPath, 'wx', mode);
    fs.writeFileSync(fd, content, 'utf8');
    fs.fsyncSync(fd);
    fs.closeSync(fd);
    fd = undefined;
    options.beforeRename?.(tempPath, targetPath);
    if (options.expectedRevision !== undefined) {
      const actualRevision = fileRevisionSync(targetPath);
      if (actualRevision !== options.expectedRevision) throw new ConcurrentWriteError(targetPath, options.expectedRevision, actualRevision);
    }
    try {
      (options.renameImpl ?? fs.renameSync)(tempPath, targetPath);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EXDEV') throw error;
      fs.copyFileSync(tempPath, targetPath);
      fs.rmSync(tempPath, { force: true });
    }
  } catch (error) {
    if (fd !== undefined) {
      try { fs.closeSync(fd); } catch { /* preserve the write/commit error */ }
    }
    try { fs.rmSync(tempPath, { force: true }); } catch { /* preserve the write/commit error */ }
    throw error;
  }
}