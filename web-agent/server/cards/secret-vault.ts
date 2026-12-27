// server/cards/secret-vault.ts —— 交互卡片的本机加密文件保管库（模型/DB/聊天只见引用与掩码）。
// 依赖主密钥盒：未配置主密钥时 fail-closed 抛 VaultUnavailableError，绝不退回明文落盘。
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { atomicWriteFileSync } from '../../kernel/atomic-file';
import type { SecretBox } from '../../kernel/secret-box';
import { hardenSecretKeyPath } from '../secrets';

export class VaultUnavailableError extends Error {
  readonly code = 'SECRET_VAULT_UNAVAILABLE';
  constructor() {
    super('本机主密钥未就绪，无法安全保存密钥；请先修复主密钥配置后重试');
  }
}

export class VaultCorruptError extends Error {
  readonly code = 'SECRET_VAULT_CORRUPT';
  constructor(detail: string) {
    super(`密钥保管库文件损坏或不可读：${detail}`);
  }
}

export class VaultEntryNotFoundError extends Error {
  readonly code = 'SECRET_VAULT_NOT_FOUND';
  constructor(ref: string) {
    super(`保管库中不存在密钥引用：${ref}`);
  }
}

export interface VaultEntryView {
  ref: string;
  masked: string;
  updatedAt: number;
  createdAt: number;
  rotatedAt: number | null;
  rotationCount: number;
  version: number;
}

interface VaultEntry {
  ciphertext: string;
  masked: string;
  updatedAt: number;
  createdAt?: number;
  rotatedAt?: number;
  rotationCount?: number;
  version?: number;
  tenantId: string;
  ref: string;
}

interface VaultFile {
  version: 1;
  entries: Record<string, VaultEntry>;
}

/** 掩码只展示末 4 位（短于 12 位时完全不展示）。 */
export function maskSecretValue(value: string): string {
  const trimmed = value.trim();
  if (trimmed.length < 12) return '••••';
  return `••••${trimmed.slice(-4)}`;
}

function entryKey(tenantId: string, ref: string): string {
  return `${tenantId}\u0000${ref}`;
}

function purposeFor(tenantId: string, ref: string): string {
  return `card-secret:${tenantId}:${ref}`;
}

function cleanSecretValue(value: string): string {
  const plain = value.trim();
  if (!plain) throw new Error('密钥不能为空');
  if (plain.length > 8192) throw new Error('密钥过长（≤8192 字符）');
  return plain;
}

/** 旧版文件只有 ref/masked/updatedAt；读取时为旧条目补齐版本/轮换字段。 */
function viewOf(entry: VaultEntry): VaultEntryView {
  return {
    ref: entry.ref,
    masked: entry.masked,
    updatedAt: entry.updatedAt,
    createdAt: entry.createdAt ?? entry.updatedAt,
    rotatedAt: entry.rotatedAt ?? null,
    rotationCount: entry.rotationCount ?? 0,
    version: entry.version ?? 1,
  };
}

export interface SecretUseContext {
  codingSessionId?: string;
  sessionId?: string;
  cardId?: string;
  subject?: string;
}

export class SecretVault {
  readonly path: string;
  private cache?: VaultFile;
  private useAuditHook?: (tenantId: string, ref: string, context?: SecretUseContext) => void;

  setUseAuditHook(hook: (tenantId: string, ref: string, context?: SecretUseContext) => void): void {
    this.useAuditHook = hook;
  }

  constructor(
    dataDir: string,
    private readonly secrets: SecretBox,
  ) {
    this.path = join(dataDir, 'secrets-vault.json');
  }

  available(): boolean {
    return this.secrets.available();
  }

  set(tenantId: string, ref: string, value: string): VaultEntryView {
    if (!this.secrets.available()) throw new VaultUnavailableError();
    const plain = cleanSecretValue(value);
    const file = this.load();
    const now = Date.now();
    const previous = file.entries[entryKey(tenantId, ref)];
    const entry: VaultEntry = {
      ciphertext: this.secrets.encrypt(plain, purposeFor(tenantId, ref)),
      masked: maskSecretValue(plain),
      updatedAt: now,
      createdAt: previous ? viewOf(previous).createdAt : now,
      rotatedAt: previous?.rotatedAt,
      rotationCount: previous?.rotationCount ?? 0,
      version: previous ? viewOf(previous).version + 1 : 1,
      tenantId,
      ref,
    };
    file.entries[entryKey(tenantId, ref)] = entry;
    this.persist(file);
    return viewOf(entry);
  }

  /** 轮换已有引用的密钥值：保留创建时间与轮换计数，版本号递增并记录 rotatedAt。 */
  rotate(tenantId: string, ref: string, value: string): VaultEntryView {
    if (!this.secrets.available()) throw new VaultUnavailableError();
    const plain = cleanSecretValue(value);
    const file = this.load();
    const key = entryKey(tenantId, ref);
    const previous = file.entries[key];
    if (!previous) throw new VaultEntryNotFoundError(ref);
    const before = viewOf(previous);
    const now = Date.now();
    const entry: VaultEntry = {
      ciphertext: this.secrets.encrypt(plain, purposeFor(tenantId, ref)),
      masked: maskSecretValue(plain),
      updatedAt: now,
      createdAt: before.createdAt,
      rotatedAt: now,
      rotationCount: before.rotationCount + 1,
      version: before.version + 1,
      tenantId,
      ref,
    };
    file.entries[key] = entry;
    this.persist(file);
    return viewOf(entry);
  }

  /** 仅服务端内部取用（如 git push / GitHub PR）；值不得回传 API/模型/日志。可选 context 用于使用审计追溯。 */
  get(tenantId: string, ref: string, context?: SecretUseContext): string | undefined {
    const entry = this.load().entries[entryKey(tenantId, ref)];
    if (!entry) return undefined;
    const value = this.secrets.decrypt(entry.ciphertext, purposeFor(tenantId, ref));
    try {
      this.useAuditHook?.(tenantId, ref, context);
    } catch {
      // 审计写入失败不阻断内部密钥取用
    }
    return value;
  }

  has(tenantId: string, ref: string): boolean {
    return Boolean(this.load().entries[entryKey(tenantId, ref)]);
  }

  list(tenantId: string): VaultEntryView[] {
    return Object.values(this.load().entries)
      .filter((entry) => entry.tenantId === tenantId)
      .map(viewOf)
      .sort((a, b) => b.updatedAt - a.updatedAt);
  }

  describe(tenantId: string, ref: string): VaultEntryView | undefined {
    const entry = this.load().entries[entryKey(tenantId, ref)];
    return entry ? viewOf(entry) : undefined;
  }

  remove(tenantId: string, ref: string): boolean {
    const file = this.load();
    const key = entryKey(tenantId, ref);
    if (!file.entries[key]) return false;
    delete file.entries[key];
    this.persist(file);
    return true;
  }

  private load(): VaultFile {
    if (this.cache) return this.cache;
    if (!existsSync(this.path)) {
      this.cache = { version: 1, entries: {} };
      return this.cache;
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(readFileSync(this.path, 'utf8'));
    } catch (error) {
      throw new VaultCorruptError(error instanceof Error ? error.message : 'JSON 解析失败');
    }
    const record = parsed as Partial<VaultFile> | null;
    if (!record || record.version !== 1 || !record.entries || typeof record.entries !== 'object') {
      throw new VaultCorruptError('缺少 version=1 或 entries');
    }
    this.cache = { version: 1, entries: { ...record.entries } };
    return this.cache;
  }

  private persist(file: VaultFile): void {
    mkdirSync(dirname(this.path), { recursive: true, mode: 0o700 });
    atomicWriteFileSync(this.path, JSON.stringify(file, null, 2));
    hardenSecretKeyPath(this.path);
    this.cache = file;
  }
}
