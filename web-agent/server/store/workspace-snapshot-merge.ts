/**
 * server/store/workspace-snapshot-merge.ts —— 行级三方合并。
 *
 * 用 `git merge-file` 把 start 相对 end 的改动反向合到当前文件：
 *   ours=current, base=end, theirs=start
 * 非重叠行保留用户改动，重叠行由 git 返回冲突，调用方整次拒绝。
 * Git 不可用、二进制或超时则返回 undefined，调用方退回安全冲突。
 */
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';

const MAX_MERGE_BYTES = 4 * 1024 * 1024;

function isText(data: Buffer): boolean {
  return data.length <= MAX_MERGE_BYTES && !data.includes(0);
}

/** 成功返回合并后的字节；冲突、二进制或 Git 不可用返回 undefined。 */
export function mergeSnapshotText(desired: Buffer, base: Buffer, current: Buffer): Buffer | undefined {
  if (!isText(desired) || !isText(base) || !isText(current)) return undefined;
  const dir = mkdtempSync(join(tmpdir(), 'maharness-merge-'));
  try {
    const ours = join(dir, 'current');
    const baseFile = join(dir, 'base');
    const theirs = join(dir, 'desired');
    writeFileSync(ours, current);
    writeFileSync(baseFile, base);
    writeFileSync(theirs, desired);
    const result = spawnSync('git', ['merge-file', '-p', ours, baseFile, theirs], {
      encoding: 'buffer',
      maxBuffer: MAX_MERGE_BYTES,
      timeout: 5000,
      windowsHide: true,
    });
    if (result.status !== 0 || !Buffer.isBuffer(result.stdout)) return undefined;
    return result.stdout;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
