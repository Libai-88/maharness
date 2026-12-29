/**
 * core/document/io.ts —— 文档工具的沙箱读取、原子另存与产物登记原语。
 *
 * 从 tools.ts 原样抽出共享，供 read/patch/pdf/pdf-template 等工具统一复用；
 * 路径防护使用 core-sdk/content 的 isDeniedReadPath / isProtectedWritePath，不另造简化规则。
 */
import { link, mkdir, readFile, stat, unlink, writeFile } from 'node:fs/promises';
import { basename, extname, join, relative } from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import type { ToolContext } from '../../kernel/plugin-api';
import { isDeniedReadPath, isProtectedWritePath } from '../../kernel/core-sdk/content';
import { isUnrestricted, resolveToolPath } from '../tools-fs/sdk';

const MAX_BYTES = 20 * 1024 * 1024;

export const hashBytes = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');

export async function inputFile(path: string, tctx: ToolContext, projectRoot: string) {
  const file = resolveToolPath(tctx, path);
  if (isDeniedReadPath(file, tctx.sandboxRoot, projectRoot) && !isUnrestricted(tctx)) throw new Error('拒绝读取受保护路径');
  const info = await stat(file);
  if (!info.isFile() || info.size > MAX_BYTES) throw new Error('需要不超过 20 MB 的普通文件');
  return { file, bytes: await readFile(file), format: extname(file).slice(1).toLowerCase() };
}

export async function publish(
  bytes: Buffer,
  format: string,
  name: string | undefined,
  tctx: ToolContext,
  sources?: { path: string; version: string }[],
  metadata?: Record<string, unknown>,
) {
  tctx.signal?.throwIfAborted();
  const stem =
    basename(name ?? 'result', extname(name ?? ''))
      .replace(/[^\p{L}\p{N}._-]/gu, '_')
      .slice(0, 80) || 'result';
  const dir = resolveToolPath(tctx, join('outputs', tctx.runId ?? randomUUID()));
  const file = resolveToolPath(tctx, join(relative(tctx.sandboxRoot, dir), `${stem}-${randomUUID().slice(0, 8)}.${format}`));
  if (!isUnrestricted(tctx) && isProtectedWritePath(file, tctx.sandboxRoot)) throw new Error('拒绝写入受保护路径');
  tctx.quota?.assertWritable(bytes.length);
  await mkdir(dir, { recursive: true });
  const temp = `${file}.tmp`;
  try {
    await writeFile(temp, bytes, { flag: 'wx' });
    tctx.signal?.throwIfAborted();
    await link(temp, file);
  } finally {
    await unlink(temp).catch(() => undefined);
  }
  if (tctx.signal?.aborted) {
    await unlink(file).catch(() => undefined);
    tctx.signal.throwIfAborted();
  }
  tctx.quota?.invalidate?.();
  const path = relative(tctx.sandboxRoot, file);
  const version = hashBytes(bytes);
  return {
    ok: true,
    data: { path, format, version, bytes: bytes.length, sources, ...metadata },
    evidence: [
      { artifact: true, kind: 'file' as const, label: basename(file), ref: path, value: { format, version, sources, ...metadata } },
    ],
  };
}
