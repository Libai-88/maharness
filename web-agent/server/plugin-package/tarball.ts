/**
 * server/plugin-package/tarball.ts —— 纯 Node 安全 .tgz（USTAR）解包与 SRI/SHA-256 完整性校验
 *
 * 供应链铁律：只解包字节，绝不执行包内任何脚本（preinstall/install/postinstall/prepare）。
 * 防逃逸：拒绝绝对路径、盘符、.. 段、符号链接/硬链接/设备/FIFO；防 tar 炸弹设大小与文件数上限。
 */
import { createHash } from 'node:crypto';
import { gunzipSync } from 'node:zlib';
import { mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve, sep } from 'node:path';

const BLOCK = 512;
const MAX_UNPACKED_BYTES = 100 * 1024 * 1024;
const MAX_FILES = 5000;

export interface TarExtractStats {
  files: number;
  bytes: number;
}

export function sha256Hex(buf: Buffer | string): string {
  return createHash('sha256').update(buf).digest('hex');
}

export function sha512Sri(buf: Buffer): string {
  return `sha512-${createHash('sha512').update(buf).digest('base64')}`;
}

/** 校验 npm dist.integrity（SRI sha512/sha384/sha256），为空时不拦截但返回计算出的 sha512 SRI。 */
export function verifyIntegrity(buf: Buffer, integrity?: string): string {
  const computed512 = sha512Sri(buf);
  if (!integrity) return computed512;
  const algo = integrity.startsWith('sha512-') ? 'sha512' : integrity.startsWith('sha256-') ? 'sha256' : '';
  if (!algo) throw new Error(`不支持的 integrity 算法: ${integrity.slice(0, 24)}`);
  const digest = createHash(algo).update(buf).digest('base64');
  if (`${algo}-${digest}` !== integrity.trim()) {
    throw new Error('包完整性校验失败：下载 tarball 的 SRI 与 registry 声明不一致');
  }
  return computed512;
}

function octalField(block: Buffer, offset: number, length: number): number {
  const raw = block
    .subarray(offset, offset + length)
    .toString('utf8')
    .replace(/\0/g, '')
    .trim();
  return raw ? Number.parseInt(raw, 8) || 0 : 0;
}

function strField(block: Buffer, offset: number, length: number): string {
  const slice = block.subarray(offset, offset + length);
  const nul = slice.indexOf(0);
  return slice.subarray(0, nul >= 0 ? nul : length).toString('utf8');
}

function isZeroBlock(block: Buffer): boolean {
  for (let i = 0; i < BLOCK; i++) if (block[i] !== 0) return false;
  return true;
}

function assertRawEntryPath(cleaned: string, rawName: string): void {
  if (!cleaned || cleaned.startsWith('/') || cleaned.includes('\0')) throw new Error(`tar 包含非法路径: ${rawName.slice(0, 80)}`);
  if (/^[A-Za-z]:/.test(cleaned)) throw new Error(`tar 包含盘符绝对路径: ${rawName.slice(0, 80)}`);
}

/** 规范化并校验 entry 相对路径，剥除 npm 标准 `package/` 前缀。 */
export function safeEntryRelative(rawName: string): string | null {
  const cleaned = rawName.replace(/\\/g, '/').replace(/^\.\//, '');
  assertRawEntryPath(cleaned, rawName);
  const parts = cleaned.split('/').filter((p) => p !== '' && p !== '.');
  if (parts.some((p) => p === '..')) throw new Error(`tar 路径逃逸被拒绝（含 ..）: ${rawName.slice(0, 80)}`);
  const stripped = parts[0] === 'package' ? parts.slice(1) : parts;
  return stripped.length ? stripped.join('/') : null;
}

function writeTarEntry(destRoot: string, rel: string, body: Buffer, type: string, stats: TarExtractStats): void {
  const rootAbs = resolve(destRoot);
  const outPath = resolve(rootAbs, rel);
  if (outPath !== rootAbs && !outPath.startsWith(rootAbs + sep)) throw new Error(`tar 目标越界: ${rel}`);
  if (type === '5') {
    mkdirSync(outPath, { recursive: true });
    return;
  }
  stats.files += 1;
  stats.bytes += body.length;
  if (stats.files > MAX_FILES || stats.bytes > MAX_UNPACKED_BYTES) throw new Error('tar 解压体积或文件数超过安全上限（疑似 tar 炸弹）');
  mkdirSync(dirname(outPath), { recursive: true });
  writeFileSync(outPath, body);
}

interface TarBlockEntry {
  typeCode: string;
  fullName: string;
  bodyStart: number;
  size: number;
  nextOffset: number;
}

function readTarBlock(buf: Buffer, offset: number): TarBlockEntry {
  const header = buf.subarray(offset, offset + BLOCK);
  const sizeStr = strField(header, 124, 12).replace(/\0/g, '').trim();
  if (sizeStr && !/^[0-7]+$/.test(sizeStr)) throw new Error(`tar 头部 size 非八进制: ${sizeStr}`);
  const size = octalField(header, 124, 12);
  const typeCode = strField(header, 156, 1) || '0';
  const name = strField(header, 0, 100);
  const prefix = strField(header, 345, 155);
  const fullName = prefix ? `${prefix}/${name}` : name;
  const bodyStart = offset + BLOCK;
  if (bodyStart + size > buf.length) throw new Error('tar 条目超出压缩包实际字节长度（截断或损坏）');
  return { typeCode, fullName, bodyStart, size, nextOffset: bodyStart + Math.ceil(size / BLOCK) * BLOCK };
}

function shouldSkipType(code: string): boolean {
  return code === 'x' || code === 'g' || code === 'L';
}

function assertAllowedType(code: string, fullName: string): void {
  if (code === '0' || code === '5' || code === '\0') return;
  throw new Error(`tar 包含被禁止的特殊条目类型 ${JSON.stringify(code)}（疑似 symlink/hardlink 逃逸）: ${fullName.slice(0, 80)}`);
}

/** 安全解包 tgz 到目标目录。 */
export function extractTarGzToDir(tgz: Buffer, destDir: string): TarExtractStats {
  const buf = gunzipSync(tgz, { maxOutputLength: MAX_UNPACKED_BYTES + BLOCK });
  const stats: TarExtractStats = { files: 0, bytes: 0 };
  mkdirSync(destDir, { recursive: true });
  let offset = 0;
  while (offset + BLOCK <= buf.length) {
    if (isZeroBlock(buf.subarray(offset, offset + BLOCK))) break;
    const entry = readTarBlock(buf, offset);
    offset = entry.nextOffset;
    if (shouldSkipType(entry.typeCode)) continue;
    assertAllowedType(entry.typeCode, entry.fullName);
    const rel = safeEntryRelative(entry.fullName);
    if (rel)
      writeTarEntry(
        destDir,
        rel,
        buf.subarray(entry.bodyStart, entry.bodyStart + entry.size),
        entry.typeCode === '\0' ? '0' : entry.typeCode,
        stats,
      );
  }
  return stats;
}

/** 计算目录树内容 SHA-256（按 posix 相对路径排序拼接路径与文件哈希，排除 node_modules/.git）。 */
export function computeTreeSha256(rootDir: string): string {
  const entries: string[] = [];
  const walk = (dir: string): void => {
    for (const e of readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      if (e.name === 'node_modules' || e.name === '.git') continue;
      const full = join(dir, e.name);
      const rel = full.slice(resolve(rootDir).length + 1).replace(/\\/g, '/');
      if (e.isDirectory()) walk(full);
      else if (e.isFile()) entries.push(`${rel}:${sha256Hex(readFileSync(full))}`);
    }
  };
  if (statSync(rootDir).isDirectory()) walk(rootDir);
  return sha256Hex(entries.join('\n'));
}
