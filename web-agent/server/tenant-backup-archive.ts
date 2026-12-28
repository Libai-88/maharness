// server/tenant-backup-archive.ts —— 租户工作区加密归档（GCM + scrypt/本机密钥派生）、校验、恢复与其它盘归档。
import { createCipheriv, createDecipheriv, createHash, hkdfSync, randomBytes, scryptSync } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { isAbsolute, join, relative, resolve } from 'node:path';
import { gzipSync, gunzipSync } from 'node:zlib';
import { backupTenantWorkspace, restoreTenantWorkspace, type TenantBackupManifest } from './tenant-backup';
import { tenantSandboxPath } from './tenant-workspace';

export interface ArchiveHeader {
  magic: 'MAHARNESS-BACKUP';
  version: 1;
  kdf: 'scrypt' | 'key';
  salt: string;
  iv: string;
  tag: string;
  createdAt: number;
  tenantId: string;
  files: number;
  bytes: number;
}

interface ArchiveEntry {
  path: string;
  mtimeMs: number;
  data: string;
}

interface ArchivePayload {
  version: 1;
  tenantId: string;
  createdAt: number;
  entries: ArchiveEntry[];
}

export interface ArchiveSecret {
  passphrase?: string;
  key?: Buffer;
}

export interface ArchivedBackupInfo {
  file: string;
  header: ArchiveHeader;
  entryCount: number;
  bytes: number;
  sha256: string;
}

const MAGIC = Buffer.from('MHB1');

function safeId(id: string): string {
  return String(id ?? '').replace(/[^A-Za-z0-9_-]/g, '_') || 'default';
}

function collect(dir: string, root = dir, entries: ArchiveEntry[] = []): ArchiveEntry[] {
  for (const item of readdirSync(dir, { withFileTypes: true })) {
    if (item.isSymbolicLink()) continue;
    const full = join(dir, item.name);
    if (item.isDirectory()) collect(full, root, entries);
    else if (item.isFile()) {
      const st = statSync(full);
      entries.push({ path: relative(root, full).replace(/\\/g, '/'), mtimeMs: st.mtimeMs, data: readFileSync(full).toString('base64') });
    }
  }
  return entries;
}

function deriveKey(secret: ArchiveSecret, salt: Buffer, kdf: ArchiveHeader['kdf']): Buffer {
  if (kdf === 'scrypt') {
    if (!secret.passphrase) throw new Error('该归档需要口令解密');
    return scryptSync(secret.passphrase, salt, 32, { N: 16384, r: 8, p: 1 });
  }
  if (!secret.key) throw new Error('该归档需要本机主密钥解密');
  return Buffer.from(hkdfSync('sha256', secret.key, salt, 'tenant-backup-archive', 32));
}

function chooseKdf(secret: ArchiveSecret): ArchiveHeader['kdf'] {
  if (secret.passphrase) return 'scrypt';
  if (secret.key) return 'key';
  throw new Error('加密归档需要口令或本机主密钥');
}

function packDir(dir: string, tenantId: string, createdAt: number, secret: ArchiveSecret): Buffer {
  const entries = collect(dir);
  const bytes = entries.reduce((sum, entry) => sum + Buffer.byteLength(entry.data, 'base64'), 0);
  const payload: ArchivePayload = { version: 1, tenantId, createdAt, entries };
  const plain = gzipSync(Buffer.from(JSON.stringify(payload), 'utf8'), { level: 6 });
  const kdf = chooseKdf(secret);
  const salt = randomBytes(16);
  const iv = randomBytes(12);
  const key = deriveKey(secret, salt, kdf);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const ct = Buffer.concat([cipher.update(plain), cipher.final()]);
  const header: ArchiveHeader = {
    magic: 'MAHARNESS-BACKUP',
    version: 1,
    kdf,
    salt: salt.toString('base64'),
    iv: iv.toString('base64'),
    tag: cipher.getAuthTag().toString('base64'),
    createdAt,
    tenantId,
    files: entries.length,
    bytes,
  };
  const headerBytes = Buffer.from(JSON.stringify(header), 'utf8');
  const len = Buffer.alloc(4);
  len.writeUInt32BE(headerBytes.length, 0);
  return Buffer.concat([MAGIC, len, headerBytes, ct]);
}

/** 把已创建的租户备份目录加密成 .mhb 归档文件，写入 dataDir/tenant-archives。 */
export function writeEncryptedTenantArchive(opts: {
  backupDir: string;
  dataDir: string;
  tenantId: string;
  secret: ArchiveSecret;
  now?: number;
  fileName?: string;
}): ArchivedBackupInfo {
  const workspace = join(opts.backupDir, 'workspace');
  if (!existsSync(workspace)) throw new Error(`备份工作区不存在: ${workspace}`);
  const createdAt = opts.now ?? Date.now();
  const outDir = join(opts.dataDir, 'tenant-archives', safeId(opts.tenantId));
  mkdirSync(outDir, { recursive: true });
  const name = opts.fileName ?? `${safeId(opts.tenantId)}-${new Date(createdAt).toISOString().replace(/[:.]/g, '-')}.mhb`;
  const file = join(outDir, name);
  const packed = packDir(workspace, opts.tenantId, createdAt, opts.secret);
  writeFileSync(file, packed);
  return parseArchiveFile(file, opts.secret);
}

function parseBuffer(buffer: Buffer): { header: ArchiveHeader; ciphertext: Buffer } {
  if (buffer.length < 8 || !buffer.subarray(0, 4).equals(MAGIC)) throw new Error('不是有效的 maharness 备份归档');
  const len = buffer.readUInt32BE(4);
  if (len <= 0 || len > 1024 * 1024 || 8 + len > buffer.length) throw new Error('备份归档头损坏');
  let header: ArchiveHeader;
  try {
    header = JSON.parse(buffer.subarray(8, 8 + len).toString('utf8')) as ArchiveHeader;
  } catch {
    throw new Error('备份归档头不是合法 JSON');
  }
  if (header.magic !== 'MAHARNESS-BACKUP' || header.version !== 1) throw new Error('不支持的备份归档版本');
  return { header, ciphertext: buffer.subarray(8 + len) };
}

function openArchive(buffer: Buffer, secret: ArchiveSecret): { header: ArchiveHeader; payload: ArchivePayload } {
  const { header, ciphertext } = parseBuffer(buffer);
  const key = deriveKey(secret, Buffer.from(header.salt, 'base64'), header.kdf);
  const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(header.iv, 'base64'));
  decipher.setAuthTag(Buffer.from(header.tag, 'base64'));
  let plain: Buffer;
  try {
    plain = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
  } catch {
    throw new Error('归档口令/主密钥错误或文件被篡改');
  }
  let payload: ArchivePayload;
  try {
    payload = JSON.parse(gunzipSync(plain).toString('utf8')) as ArchivePayload;
  } catch {
    throw new Error('归档正文损坏');
  }
  if (payload.version !== 1 || !Array.isArray(payload.entries)) throw new Error('归档正文版本非法');
  return { header, payload };
}

/** 只校验不写盘：解密认证 + 条目路径安全 + 文件数/字节数一致性。 */
export function verifyTenantArchive(file: string, secret: ArchiveSecret): ArchivedBackupInfo & { ok: true } {
  const info = parseArchiveFile(file, secret);
  return { ...info, ok: true };
}

export function parseArchiveFile(file: string, secret: ArchiveSecret): ArchivedBackupInfo {
  if (!existsSync(file)) throw new Error(`归档文件不存在: ${file}`);
  const buffer = readFileSync(file);
  const { header, payload } = openArchive(buffer, secret);
  let bytes = 0;
  for (const entry of payload.entries) {
    if (!entry || typeof entry.path !== 'string' || entry.path.includes('..') || isAbsolute(entry.path)) {
      throw new Error('归档条目路径非法');
    }
    bytes += Buffer.byteLength(entry.data, 'base64');
  }
  if (bytes !== header.bytes || payload.entries.length !== header.files) throw new Error('归档清单与正文不一致');
  return {
    file,
    header,
    entryCount: payload.entries.length,
    bytes,
    sha256: createHash('sha256').update(buffer).digest('hex'),
  };
}

export function writePayloadToDir(payload: ArchivePayload, dir: string): void {
  const root = resolve(dir);
  for (const entry of payload.entries) {
    const target = resolve(root, entry.path);
    if (target !== root && !target.startsWith(`${root}\\`) && !target.startsWith(`${root}/`)) throw new Error('归档条目越界');
    mkdirSync(join(target, '..'), { recursive: true });
    writeFileSync(target, Buffer.from(entry.data, 'base64'));
  }
}

export function dryRunArchiveRestore(opts: { file: string; base: string; dataDir: string; secret: ArchiveSecret; tenantId?: string }): {
  ok: true;
  header: ArchiveHeader;
  entryCount: number;
  bytes: number;
  tenantId: string;
  target: string;
  targetExists: boolean;
  requiresSafetySnapshot: boolean;
  warnings: string[];
} {
  const info = parseArchiveFile(opts.file, opts.secret);
  const tenantId = opts.tenantId || info.header.tenantId;
  const target = tenantSandboxPath(opts.base, tenantId);
  const targetExists = existsSync(target);
  const warnings: string[] = [];
  if (targetExists) warnings.push('恢复前将自动创建当前工作区安全快照，原目录保留为 pre-restore 备份');
  if (tenantId !== info.header.tenantId) warnings.push(`归档来自租户 ${info.header.tenantId}，将恢复到 ${tenantId}`);
  return {
    ok: true,
    header: info.header,
    entryCount: info.entryCount,
    bytes: info.bytes,
    tenantId,
    target,
    targetExists,
    requiresSafetySnapshot: targetExists,
    warnings,
  };
}

export function restoreTenantArchive(opts: {
  file: string;
  base: string;
  dataDir: string;
  secret: ArchiveSecret;
  tenantId?: string;
  now?: number;
}): { target: string; tenantId: string; safetyBackup?: string; previous?: string; restoredFiles: number } {
  const { header, payload } = openArchive(readFileSync(opts.file), opts.secret);
  const tenantId = opts.tenantId || header.tenantId;
  const target = tenantSandboxPath(opts.base, tenantId);
  const now = opts.now ?? Date.now();
  let safetyBackup: string | undefined;
  if (existsSync(target)) {
    safetyBackup = backupTenantWorkspace({ base: opts.base, dataDir: opts.dataDir, tenantId, now }).dir;
  }
  const staging = join(opts.dataDir, 'tenant-restore-staging', `${safeId(tenantId)}-${now.toString(36)}-${randomBytes(4).toString('hex')}`);
  try {
    mkdirSync(join(staging, 'workspace'), { recursive: true });
    writePayloadToDir(payload, join(staging, 'workspace'));
    const manifest: TenantBackupManifest = {
      version: 1,
      tenantId,
      base: opts.base,
      source: target,
      createdAt: payload.createdAt,
      bytes: header.bytes,
      files: header.files,
    };
    writeFileSync(join(staging, 'manifest.json'), JSON.stringify(manifest, null, 2), 'utf8');
    const restored = restoreTenantWorkspace({ base: opts.base, dataDir: opts.dataDir, backupDir: staging, tenantId, now });
    return {
      target: restored.target,
      tenantId,
      restoredFiles: payload.entries.length,
      ...(safetyBackup ? { safetyBackup } : {}),
      ...(restored.previous ? { previous: restored.previous } : {}),
    };
  } finally {
    rmSync(staging, { recursive: true, force: true });
  }
}

/** “异地”仅指用户选择的本机其它盘符/外接目录，不做云上传。 */
export function copyArchiveToLocalDir(opts: { file: string; targetDir: string }): {
  file: string;
  targetDir: string;
  sha256: string;
  bytes: number;
} {
  const targetDir = opts.targetDir.trim();
  if (!targetDir || !isAbsolute(targetDir)) throw new Error('归档目标必须是本机绝对路径（其它盘符或外接目录）');
  if (/^(https?|s3|oss|ftp):/i.test(targetDir)) throw new Error('不支持云/网络地址，仅允许本机目录');
  if (!existsSync(opts.file)) throw new Error(`归档文件不存在: ${opts.file}`);
  if (!existsSync(targetDir)) mkdirSync(targetDir, { recursive: true });
  if (!statSync(targetDir).isDirectory()) throw new Error('归档目标不是目录');
  const target = join(targetDir, opts.file.split(/[\\/]/).pop() as string);
  if (resolve(target) === resolve(opts.file))
    return {
      file: target,
      targetDir,
      sha256: createHash('sha256').update(readFileSync(target)).digest('hex'),
      bytes: statSync(target).size,
    };
  copyFileSync(opts.file, target);
  const buffer = readFileSync(target);
  return { file: target, targetDir, sha256: createHash('sha256').update(buffer).digest('hex'), bytes: buffer.length };
}
