/**
 * server/db.ts —— SQLite 持久化（better-sqlite3，同步 API，零配置）
 * 表（与 CREATE TABLE 一致）：sessions / messages / providers / models / personas / workspaces / agent_checkpoints / plugin_state；plugin_state 预留（插件状态由内核注册表与 plugin.json 承载），缓存落 data/cache.json。
 */
import { type ModelRow, type PersonaRow, providerPurpose, type ProviderRow, type StoreKeyStatus } from './db-schema';
import type { AuthorizationAuditPage, AuthorizationAuditQuery, AuthorizationAuditRow, AuthorizationAuditStats } from './store/audit-types';
export * from './db-schema';
import type Database from 'better-sqlite3';
import { appendAuditEntry, auditStats, listAuditPage, listAuditRows, runAuditRetention } from './store/audit-repo';
import type { AuditRetentionPolicy, AuditRetentionPreview } from './store/audit-retention';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import type { Message, Session } from '../kernel/types';
import { decryptSecret, encryptSecret, isEncrypted } from './secrets';
import { decryptPurposeSecret, encryptPurposeSecret, isPurposeEncrypted } from '../kernel/secret-box';
import type { SecretKeyInfo } from './secrets';
import { RunRepository } from './run-store';
import { MaterialRepository } from './materials';
import { AutomationRepository } from './automations';
import { ScheduleRepository } from './schedule-store';
import { ExperienceRepository } from './experience-store';
import { EvidenceRepository } from './evidence/repository';
import { CardsRepository } from './store/cards-repo';
import { CodingRepository } from './store/coding-repo';
import { SqliteModelRepo } from './store/sqlite/models';
import { SqliteProviderRepo } from './store/sqlite/providers';
import { SqliteSessionRepo, type SessionCursorPage, type SessionMessagePage } from './store/sqlite/sessions';
import type { SessionCursor } from './session-cursor';
import type { MessageCursor } from './message-cursor';
import { SqliteTenantRepo } from './store/sqlite/tenants';
import { workspacePathKey } from './workspace-path';
import {
  applyColumnMigrations,
  DB_SCHEMA_VERSION as STORE_SCHEMA_VERSION,
  migrateDatabase,
  openStoreDatabase,
} from './store/sqlite/bootstrap';
import { autoMaintain as runAutoMaintain, BACKUP_KEEP as STORE_BACKUP_KEEP, listBackups as readBackups } from './store/sqlite/backup';
import { databaseStats as readDatabaseStats } from './db-maintenance';
export { hasEncryptedProviderKeys } from './provider-key-probe';

export class Store {
  private db: Database.Database;
  readonly runs: RunRepository;
  readonly materials: MaterialRepository;
  readonly automations: AutomationRepository;
  readonly schedules: ScheduleRepository;
  readonly experience: ExperienceRepository;
  readonly evidence: EvidenceRepository; // 证据包与风险接受
  readonly cards: CardsRepository;
  readonly coding: CodingRepository; // 通用卡片与本地编码会话
  /** 聚合根仓库：SQL 已搬到 server/store/sqlite/*，Store 只做装配与门面（ADR 0007） */
  private readonly providerRepo: SqliteProviderRepo;
  private readonly modelRepo: SqliteModelRepo;
  private readonly sessionRepo: SqliteSessionRepo;
  private readonly tenantRepo: SqliteTenantRepo;
  /** 主密钥：传入则 api_key 加密落库（读取时解密）；缺省（测试/无密钥环境）明文兜底 */
  private secretKey?: Buffer;
  /** 主密钥来历（A7）：决定状态接口里的 hasMasterKey 口径；未传时按有无密钥推断 */
  private readonly masterKey?: SecretKeyInfo;
  private checkpointRetentionMs: number;
  /**
   * A7-2：本次运行中「解不开密」的 provider（id → 原因），读取时实时维护。
   * 只在内存——密钥换了就是换了，重启后按新一遍读取如实复现，比落库一个状态列更不易失真。
   */
  private readonly brokenKeys = new Map<string, string>();
  /** 已告警过的 provider（避免状态接口/列表轮询把解密失败刷成日志洪水） */
  private readonly warnedKeys = new Set<string>();
  /** 库里是否见过 v1: 密文（迁移循环/解密路径顺带记录，供状态接口） */
  private seenCiphertext = false;

  constructor(
    dbFile: string,
    opts: {
      secretKey?: Buffer;
      masterKey?: SecretKeyInfo;
      checkpointRetentionMs?: number;
      migrationSources?: { configFile: string; pluginDirs: string[] };
    } = {},
  ) {
    this.secretKey = opts.secretKey;
    this.masterKey = opts.masterKey;
    const retention = opts.checkpointRetentionMs ?? Store.CHECKPOINT_RETENTION_MS;
    this.checkpointRetentionMs = Number.isFinite(retention) ? Math.max(60_000, Math.floor(retention)) : Store.CHECKPOINT_RETENTION_MS;
    this.db = openStoreDatabase(dbFile);
    try {
      migrateDatabase(this.db, dbFile, {
        schemaVersion: Store.DB_SCHEMA_VERSION,
        migrationSources: opts.migrationSources,
      });
      applyColumnMigrations(this.db, {
        secretKey: this.secretKey,
        markCiphertext: () => {
          this.seenCiphertext = true;
        },
        encryptKey: (plain, providerId) => this.encryptKey(plain, providerId),
      });
    } catch (err) {
      // 启动自检失败时释放连接：否则损坏/版本不匹配的库会一直占着文件句柄，
      // Windows 下既无法换入恢复备份，进程退出前也无法删除。
      try {
        this.db.close();
      } catch {
        /* 已关闭 */
      }
      throw err;
    }
    this.runs = new RunRepository(this.db);
    this.evidence = new EvidenceRepository(this.db);
    this.materials = new MaterialRepository(this.db);
    this.automations = new AutomationRepository(this.db);
    this.schedules = new ScheduleRepository(this.db);
    this.experience = new ExperienceRepository(this.db);
    this.cards = new CardsRepository(this.db);
    this.coding = new CodingRepository(this.db);
    this.providerRepo = new SqliteProviderRepo(this.db, {
      decrypt: (blob, id) => this.decryptKey(blob, id),
      encrypt: (plain, id) => this.encryptKey(plain, id),
      withKeyState: (row) => this.withKeyState(row),
      forget: (id) => {
        this.brokenKeys.delete(id);
        this.warnedKeys.delete(id);
      },
    });
    this.modelRepo = new SqliteModelRepo(this.db);
    this.sessionRepo = new SqliteSessionRepo(this.db, { assertIdle: (id) => this.assertSessionIdle(id) });
    this.tenantRepo = new SqliteTenantRepo(this.db);
    this.experience.interruptRunning();
  }
  /** 当前数据库 schema 版本（PRAGMA user_version） */
  get schemaVersion(): number {
    return Number(this.db.pragma('user_version', { simple: true }));
  }
  /** 校验数据库完整性（integrity_check）；返回错误清单（空 = 通过） */
  integrityCheck(): string[] {
    const rows = this.db.pragma('integrity_check') as { integrity_check: string }[];
    return rows.map((r) => r.integrity_check).filter((r) => r !== 'ok');
  }
  /** 一致性维护：checkpoint 清理 + WAL 截断（备份前/日常维护调用） */
  vacuum(): void {
    try {
      this.db.pragma('wal_checkpoint(TRUNCATE)');
    } catch {
      /* 只读连接等场景下失败不致命 */
    }
  }
  /** 热备份到目标路径（better-sqlite3 backup API：备份过程中页面写入不中断） */
  backupTo(targetFile: string): Promise<void> {
    return this.db.backup(targetFile) as unknown as Promise<void>;
  }
  /** 备份与数据运维中心使用的库体积/分表统计快照（只读）。 */
  maintenanceStats(dbFile: string): ReturnType<typeof readDatabaseStats> {
    return readDatabaseStats(this.db, dbFile);
  }

  /** 数据库 schema 当前版本；结构变更必须追加不可变迁移文件并同步 manifest。 */
  static readonly DB_SCHEMA_VERSION = STORE_SCHEMA_VERSION;
  /** 启动备份保留份数（data/backups/ 下最多保留多少份） */
  static readonly BACKUP_KEEP = STORE_BACKUP_KEEP;

  /** 数据库自动维护：启动备份（保留最近 N 份）+ 完整性校验 + 损坏自动恢复。 */
  static autoMaintain(dbFile: string): void {
    runAutoMaintain(dbFile, Store.BACKUP_KEEP);
  }

  /** 列出 data/backups/ 下现有备份文件（供管理端点展示） */
  static listBackups(dbFile: string): { name: string; sizeBytes: number; modifiedAt: number }[] {
    return readBackups(dbFile);
  }

  /** 关闭数据库连接（嵌入场景清理临时数据目录前调用，释放 Windows 文件句柄） */
  close(): void {
    try {
      this.db.close();
    } catch {
      /* 已关闭 */
    }
  }

  appendAuthorizationAudit(entry: Omit<AuthorizationAuditRow, 'id' | 'occurredAt'> & { occurredAt?: number }): void {
    appendAuditEntry(this.db, entry);
  }
  runAuthorizationAuditRetention(
    policy: AuditRetentionPolicy,
    execute: boolean,
  ): { deleted: number; remaining: number; preview?: AuditRetentionPreview } {
    return runAuditRetention(this.db, policy, execute);
  }
  listAuthorizationAudit(limit = 100): AuthorizationAuditRow[] {
    return listAuditRows(this.db, limit);
  }
  queryAuthorizationAudit(query: AuthorizationAuditQuery = {}): AuthorizationAuditPage {
    return listAuditPage(this.db, query);
  }
  authorizationAuditStats(): AuthorizationAuditStats {
    return auditStats(this.db);
  }

  /**
   * 解密存储密钥（唯一出口）；无主密钥时原样透传（明文兜底）。
   * A7-2：解不开**不再静默**——按 provider 记录 keyBroken 原因（内存态，供
   * listProviders/getProvider 的返回行与 keyStatus()），启动时那次 console.warn 之外，
   * 调用方与 /api/security 都能拿到「是哪个 provider、为什么不可解」的结构化事实。
   * 返回值的口径维持原样（失败仍返回空串/透传），避免一次改动同时改掉鉴权头内容；
   * 「不可解」这个故障由 keyBroken 字段承载，前端据此出真实横幅。
   */
  private decryptKey(blob: string, providerId?: string): string {
    if (isEncrypted(blob) || isPurposeEncrypted(blob)) this.seenCiphertext = true;
    if (!this.secretKey || !blob) {
      // 库里是密文而本次运行没有主密钥（secret.key 丢失/异常被保留）：返回值口径
      // 保持历史行为（密文原样透传，见 server/tests/db.spec.ts 对无密钥 Store 的断言），
      // 但**必须记账**：否则调用方只看 apiKey 时又回到「看起来已配置」的假象。
      if ((isEncrypted(blob) || isPurposeEncrypted(blob)) && providerId) this.brokenKeys.set(providerId, 'no-master-key');
      return blob;
    }
    try {
      const plain = isPurposeEncrypted(blob)
        ? decryptPurposeSecret(blob, this.secretKey, providerId ? providerPurpose(providerId) : undefined)
        : decryptSecret(blob, this.secretKey);
      if (providerId) this.brokenKeys.delete(providerId); // 修好了就摘掉故障标记，不留残余
      return plain;
    } catch (err) {
      if (providerId) {
        // 同一行同一原因只报一次：状态接口/列表轮询不该把日志刷满
        if (!this.warnedKeys.has(providerId)) {
          this.warnedKeys.add(providerId);
          console.warn(
            `[store] provider ${providerId} 的 api_key 解密失败（密钥变更或密文损坏），该供应商不可用:`,
            err instanceof Error ? err.message : String(err),
          );
        }
        this.brokenKeys.set(providerId, 'decrypt-failed');
      }
      return '';
    }
  }

  /** 加密落库（唯一入口）；无主密钥时明文写入（向后兼容测试/无密钥环境） */
  private encryptKey(plain: string, providerId?: string): string {
    if (!this.secretKey || !plain) return plain;
    return providerId ? encryptPurposeSecret(plain, this.secretKey, providerPurpose(providerId)) : encryptSecret(plain, this.secretKey);
  }

  /** 给读取到的行补 keyBroken 字段（唯一装配点，避免各处漏填） */
  private withKeyState(r: ProviderRow): ProviderRow {
    const reason = this.brokenKeys.get(r.id);
    if (!reason) return r;
    return { ...r, keyBroken: true, keyBrokenReason: reason };
  }

  /** 某 provider 的 api_key 当前是否不可解（路由层/状态接口用） */
  isKeyBroken(id: string): boolean {
    return this.brokenKeys.has(id);
  }

  /**
   * A7-2 状态快照：主密钥是否可用 + 哪些 provider 的密钥不可解。
   * `GET /api/security` 直接返回它；调用一次 listProviders 以刷新记账。
   * hasMasterKey 口径优先取 resolveSecretKey() 的结果（无密钥 = 本次没拿到密钥），
   * 未传 masterKey 时退化为「传入了 Buffer」。
   */
  keyStatus(): StoreKeyStatus {
    const rows = this.listProviders();
    return {
      hasMasterKey: this.masterKey ? !!this.masterKey.key : !!this.secretKey,
      hasCiphertext: this.seenCiphertext || rows.some((r) => r.keyBroken),
      broken: rows.filter((r) => r.keyBroken).map((r) => ({ id: r.id, label: r.label, reason: r.keyBrokenReason ?? 'decrypt-failed' })),
    };
  }

  // ---------- providers（网页端管理，DB 为唯一来源；api_key 加密落库） ----------

  listProviders(): ProviderRow[] {
    return this.providerRepo.listProviders();
  }
  getProvider(id: string): ProviderRow | undefined {
    return this.providerRepo.getProvider(id);
  }
  upsertProvider(p: Parameters<SqliteProviderRepo['upsertProvider']>[0]): void {
    this.providerRepo.upsertProvider(p);
  }
  deleteProvider(id: string, expectedUpdatedAt?: number): void {
    this.providerRepo.deleteProvider(id, expectedUpdatedAt);
  }
  setProviderEnabled(id: string, enabled: number): void {
    this.providerRepo.setProviderEnabled(id, enabled);
  }

  // ---------- models（Provider 下的模型与能力，路由的事实源） ----------

  listModels(providerId?: string): ModelRow[] {
    return this.modelRepo.listModels(providerId);
  }
  upsertModel(m: Parameters<SqliteModelRepo['upsertModel']>[0]): void {
    this.modelRepo.upsertModel(m);
  }

  updateModel(m: Parameters<SqliteModelRepo['updateModel']>[0], expectedUpdatedAt: number): void {
    this.modelRepo.updateModel(m, expectedUpdatedAt);
  }

  /** Batch model refresh is all-or-nothing: a failed capability row cannot leave a partial catalog. */
  upsertModels(models: Parameters<SqliteModelRepo['upsertModels']>[0]): void {
    this.modelRepo.upsertModels(models);
  }

  deleteModel(providerId: string, modelId: string): void {
    this.modelRepo.deleteModel(providerId, modelId);
  }

  // ---------- personas（用户人设，网页端管理） ----------

  listPersonas(): PersonaRow[] {
    return this.db
      .prepare(
        'SELECT id, name, content, enabled, sort_order AS sortOrder, created_at AS createdAt, updated_at AS updatedAt FROM personas ORDER BY sort_order ASC, created_at ASC',
      )
      .all() as PersonaRow[];
  }

  getPersona(id: string): PersonaRow | undefined {
    return this.db
      .prepare(
        'SELECT id, name, content, enabled, sort_order AS sortOrder, created_at AS createdAt, updated_at AS updatedAt FROM personas WHERE id = ?',
      )
      .get(id) as PersonaRow | undefined;
  }

  upsertPersona(p: { id: string; name: string; content: string; enabled?: number; sortOrder?: number }): void {
    const now = Date.now();
    const existing = this.getPersona(p.id);
    if (existing) {
      this.db
        .prepare('UPDATE personas SET name=?, content=?, enabled=?, sort_order=?, updated_at=? WHERE id=?')
        .run(p.name, p.content, p.enabled ?? existing.enabled, p.sortOrder ?? existing.sortOrder, now, p.id);
    } else {
      this.db
        .prepare('INSERT INTO personas (id, name, content, enabled, sort_order, created_at, updated_at) VALUES (?,?,?,?,?,?,?)')
        .run(p.id, p.name, p.content, p.enabled ?? 1, p.sortOrder ?? 0, now, now);
    }
  }

  deletePersona(id: string): void {
    this.db.prepare('DELETE FROM personas WHERE id = ?').run(id);
  }

  // ---------- sessions ----------

  listTenants(): {
    id: string;
    name: string;
    maxSessions: number;
    maxActiveRuns: number;
    maxCostUsd: number;
    maxStorageBytes: number;
    maxToolCallsPerMinute: number;
    createdAt: number;
  }[] {
    return this.db
      .prepare(
        'SELECT id, name, max_sessions AS maxSessions, max_active_runs AS maxActiveRuns, max_cost_usd AS maxCostUsd, max_storage_bytes AS maxStorageBytes, max_tool_calls_per_minute AS maxToolCallsPerMinute, created_at AS createdAt FROM tenants ORDER BY created_at ASC, id ASC',
      )
      .all() as {
      id: string;
      name: string;
      maxSessions: number;
      maxActiveRuns: number;
      maxCostUsd: number;
      maxStorageBytes: number;
      maxToolCallsPerMinute: number;
      createdAt: number;
    }[];
  }

  hasTenant(id: string): boolean {
    return !!this.db.prepare('SELECT 1 AS x FROM tenants WHERE id = ?').get(id);
  }
  getTenant(id: string): ReturnType<SqliteTenantRepo['getTenant']> {
    return this.tenantRepo.getTenant(id);
  }

  createTenant(
    id: string,
    name: string,
    maxSessions = 0,
    maxActiveRuns = 0,
    maxCostUsd = 0,
    maxStorageBytes = 0,
    maxToolCallsPerMinute = 0,
  ): {
    id: string;
    name: string;
    maxSessions: number;
    maxActiveRuns: number;
    maxCostUsd: number;
    maxStorageBytes: number;
    maxToolCallsPerMinute: number;
    createdAt: number;
  } {
    const safeId = String(id ?? '').trim();
    const safeName = String(name ?? '').trim() || safeId;
    if (!safeId) throw new Error('租户 id 不能为空');
    const limit = Math.max(0, Math.min(100_000, Math.trunc(Number(maxSessions) || 0)));
    const runLimit = Math.max(0, Math.min(1_000, Math.trunc(Number(maxActiveRuns) || 0)));
    const costLimit = Math.max(0, Math.min(1_000_000_000, Number(maxCostUsd) || 0));
    const storageLimit = Math.max(0, Math.min(Number.MAX_SAFE_INTEGER, Math.trunc(Number(maxStorageBytes) || 0)));
    const toolLimit = Math.max(0, Math.min(1_000_000, Math.trunc(Number(maxToolCallsPerMinute) || 0)));
    const now = Date.now();
    this.db
      .prepare(
        'INSERT INTO tenants (id, name, max_sessions, max_active_runs, max_cost_usd, max_storage_bytes, max_tool_calls_per_minute, created_at) VALUES (?,?,?,?,?,?,?,?)',
      )
      .run(safeId, safeName, limit, runLimit, costLimit, storageLimit, toolLimit, now);
    return {
      id: safeId,
      name: safeName,
      maxSessions: limit,
      maxActiveRuns: runLimit,
      maxCostUsd: costLimit,
      maxStorageBytes: storageLimit,
      maxToolCallsPerMinute: toolLimit,
      createdAt: now,
    };
  }

  updateTenantQuotas(
    id: string,
    patch: {
      maxSessions?: number;
      maxActiveRuns?: number;
      maxCostUsd?: number;
      maxStorageBytes?: number;
      maxToolCallsPerMinute?: number;
    },
  ): ReturnType<Store['getTenant']> {
    const existing = this.getTenant(id);
    if (!existing) return undefined;
    const sessions =
      patch.maxSessions === undefined ? existing.maxSessions : Math.max(0, Math.min(100_000, Math.trunc(Number(patch.maxSessions) || 0)));
    const runs =
      patch.maxActiveRuns === undefined
        ? existing.maxActiveRuns
        : Math.max(0, Math.min(1_000, Math.trunc(Number(patch.maxActiveRuns) || 0)));
    const cost = patch.maxCostUsd === undefined ? existing.maxCostUsd : Math.max(0, Math.min(1_000_000_000, Number(patch.maxCostUsd) || 0));
    const storage =
      patch.maxStorageBytes === undefined
        ? existing.maxStorageBytes
        : Math.max(0, Math.min(Number.MAX_SAFE_INTEGER, Math.trunc(Number(patch.maxStorageBytes) || 0)));
    const tools =
      patch.maxToolCallsPerMinute === undefined
        ? existing.maxToolCallsPerMinute
        : Math.max(0, Math.min(1_000_000, Math.trunc(Number(patch.maxToolCallsPerMinute) || 0)));
    this.db
      .prepare(
        'UPDATE tenants SET max_sessions = ?, max_active_runs = ?, max_cost_usd = ?, max_storage_bytes = ?, max_tool_calls_per_minute = ? WHERE id = ?',
      )
      .run(sessions, runs, cost, storage, tools, id);
    return this.getTenant(id);
  }

  createApiToken(input: { tenantId: string; role: 'admin' | 'member' | 'readonly'; label?: string; expiresAt?: number }): {
    id: string;
    token: string;
    tenantId: string;
    role: string;
    label?: string;
    createdAt: number;
    expiresAt?: number;
  } {
    const id = randomUUID();
    const token = `mh_${randomBytes(32).toString('base64url')}`;
    const createdAt = Date.now();
    this.db
      .prepare(`INSERT INTO api_tokens (id, tenant_id, role, token_hash, label, created_at, expires_at)
      VALUES (?,?,?,?,?,?,?)`)
      .run(id, input.tenantId, input.role, this.hashApiToken(token), input.label ?? null, createdAt, input.expiresAt ?? null);
    return {
      id,
      token,
      tenantId: input.tenantId,
      role: input.role,
      ...(input.label ? { label: input.label } : {}),
      createdAt,
      ...(input.expiresAt ? { expiresAt: input.expiresAt } : {}),
    };
  }

  findApiToken(token: string):
    | {
        id: string;
        tenantId: string;
        role: 'admin' | 'member' | 'readonly';
        createdAt: number;
        expiresAt?: number;
      }
    | undefined {
    if (!token) return undefined;
    const row = this.db
      .prepare(`SELECT id, tenant_id AS tenantId, role, created_at AS createdAt, expires_at AS expiresAt
      FROM api_tokens WHERE token_hash = ? AND revoked_at IS NULL`)
      .get(this.hashApiToken(token)) as
      | {
          id: string;
          tenantId: string;
          role: 'admin' | 'member' | 'readonly';
          createdAt: number;
          expiresAt?: number;
        }
      | undefined;
    if (!row) return undefined;
    if (row.expiresAt && row.expiresAt <= Date.now()) return undefined;
    try {
      this.db.prepare('UPDATE api_tokens SET last_used_at = ? WHERE id = ?').run(Date.now(), row.id);
    } catch {
      /* 统计失败不影响鉴权 */
    }
    return row;
  }

  listApiTokens(tenantId?: string): {
    id: string;
    tenantId: string;
    role: string;
    label?: string;
    createdAt: number;
    expiresAt?: number;
    revokedAt?: number;
    lastUsedAt?: number;
  }[] {
    const rows = tenantId
      ? this.db
          .prepare(`SELECT id, tenant_id AS tenantId, role, label, created_at AS createdAt,
          expires_at AS expiresAt, revoked_at AS revokedAt, last_used_at AS lastUsedAt
          FROM api_tokens WHERE tenant_id = ? ORDER BY created_at DESC`)
          .all(tenantId)
      : this.db
          .prepare(`SELECT id, tenant_id AS tenantId, role, label, created_at AS createdAt,
          expires_at AS expiresAt, revoked_at AS revokedAt, last_used_at AS lastUsedAt
          FROM api_tokens ORDER BY created_at DESC`)
          .all();
    return rows as {
      id: string;
      tenantId: string;
      role: string;
      label?: string;
      createdAt: number;
      expiresAt?: number;
      revokedAt?: number;
      lastUsedAt?: number;
    }[];
  }

  revokeApiToken(id: string): boolean {
    const result = this.db.prepare('UPDATE api_tokens SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL').run(Date.now(), id);
    return result.changes > 0;
  }

  saveApprovalRequest(input: {
    id: string;
    sessionId?: string;
    tenantId: string;
    name: string;
    summary: string;
    args?: unknown;
    createdAt: number;
    expiresAt: number;
  }): void {
    this.db
      .prepare(`INSERT INTO approval_requests
      (id, session_id, tenant_id, name, summary, args, created_at, expires_at)
      VALUES (?,?,?,?,?,?,?,?)
      ON CONFLICT(id) DO UPDATE SET
        session_id=excluded.session_id, tenant_id=excluded.tenant_id, name=excluded.name,
        summary=excluded.summary, args=excluded.args, created_at=excluded.created_at, expires_at=excluded.expires_at`)
      .run(
        input.id,
        input.sessionId ?? null,
        input.tenantId,
        input.name,
        input.summary,
        input.args === undefined ? null : JSON.stringify(input.args),
        input.createdAt,
        input.expiresAt,
      );
  }

  decideApprovalRequest(id: string, decision: 'approved' | 'rejected' | 'expired' | 'withdrawn', reason?: string): void {
    this.db
      .prepare('UPDATE approval_requests SET decided_at = ?, decision = ?, reason = ? WHERE id = ?')
      .run(Date.now(), decision, reason ?? null, id);
  }

  /** 进程启动时调用：审批板是内存态，重启后所有未决审批都不再有等待者。
   *  标记为 expired:restart 并返回会话归属，供上层自动 resume，避免幽灵审批卡。 */
  expireOrphanedApprovalRequests(now = Date.now()): { id: string; sessionId: string; tenantId: string }[] {
    const rows = this.db
      .prepare(`SELECT id, session_id AS sessionId, tenant_id AS tenantId
      FROM approval_requests WHERE decided_at IS NULL AND session_id IS NOT NULL`)
      .all() as {
      id: string;
      sessionId: string;
      tenantId: string;
    }[];
    if (!rows.length) return [];
    const update = this.db.prepare(
      'UPDATE approval_requests SET decided_at = ?, decision = ?, reason = ? WHERE id = ? AND decided_at IS NULL',
    );
    const tx = this.db.transaction((items: typeof rows) => {
      for (const item of items) update.run(now, 'expired', 'restart', item.id);
    });
    tx(rows);
    return rows;
  }

  listApprovalRequests(
    tenantId: string,
    sessionId?: string,
  ): {
    id: string;
    sessionId?: string | null;
    tenantId: string;
    name: string;
    summary: string;
    createdAt: number;
    expiresAt: number;
    decidedAt?: number | null;
    decision?: string | null;
    reason?: string | null;
  }[] {
    const rows = sessionId
      ? this.db
          .prepare(`SELECT id, session_id AS sessionId, tenant_id AS tenantId, name, summary,
          created_at AS createdAt, expires_at AS expiresAt, decided_at AS decidedAt, decision, reason
          FROM approval_requests WHERE tenant_id = ? AND session_id = ? ORDER BY created_at DESC LIMIT 100`)
          .all(tenantId, sessionId)
      : this.db
          .prepare(`SELECT id, session_id AS sessionId, tenant_id AS tenantId, name, summary,
          created_at AS createdAt, expires_at AS expiresAt, decided_at AS decidedAt, decision, reason
          FROM approval_requests WHERE tenant_id = ? ORDER BY created_at DESC LIMIT 100`)
          .all(tenantId);
    return rows as {
      id: string;
      sessionId?: string | null;
      tenantId: string;
      name: string;
      summary: string;
      createdAt: number;
      expiresAt: number;
      decidedAt?: number | null;
      decision?: string | null;
      reason?: string | null;
    }[];
  }

  private hashApiToken(token: string): string {
    return createHash('sha256').update(String(token)).digest('hex');
  }
  countSessions(tenantId = 'default'): number {
    return this.sessionRepo.countSessions(tenantId);
  }
  listSessions(tenantId = 'default'): Session[] {
    return this.sessionRepo.listSessions(tenantId);
  }
  listSessionsPage(tenantId = 'default', limit?: number, offset = 0, workspaceId?: string): Session[] {
    return this.sessionRepo.listSessionsPage(tenantId, limit, offset, workspaceId);
  }
  listSessionsCursorPage(tenantId = 'default', limit = 50, workspaceId?: string, cursor?: SessionCursor): SessionCursorPage {
    return this.sessionRepo.listSessionsCursorPage(tenantId, limit, workspaceId, cursor);
  }
  countSessionsScoped(tenantId = 'default', workspaceId?: string): number {
    return this.sessionRepo.countSessionsScoped(tenantId, workspaceId);
  }
  searchSessions(...args: Parameters<SqliteSessionRepo['searchSessions']>): ReturnType<SqliteSessionRepo['searchSessions']> {
    return this.sessionRepo.searchSessions(...args);
  }
  getSession(id: string, tenantId?: string): Session | undefined {
    return this.sessionRepo.getSession(id, tenantId);
  }
  createSession(...args: [string, string?, string?, string?, string?, Session['agentMode']?]): Session {
    return this.sessionRepo.createSession(...args);
  }
  updateSession(
    id: string,
    patch: Partial<Pick<Session, 'title' | 'model' | 'provider' | 'mode' | 'agentMode' | 'planPending' | 'role' | 'archived' | 'pinned'>>,
  ): void {
    this.sessionRepo.updateSession(id, patch);
  }
  touchSession(id: string): void {
    this.sessionRepo.touchSession(id);
  }
  setSessionLineage(id: string, lineage: import('../contracts/api').SessionLineagePatch): void {
    this.sessionRepo.setSessionLineage(id, lineage);
  }
  /** 删除会话（事务原子：messages 与 sessions 双删要么都成、要么都不成——参照 deleteSessions 写法） */
  deleteSession(id: string): void {
    this.deleteSessions([id]);
  }
  /** 批量删除会话（事务原子：全部成功或全部失败）
   *  同步清理 agent_checkpoints——否则删除后 resume=true 会从孤儿断点"复活"已删会话 */
  deleteSessions(ids: string[], tenantId?: string): number {
    return this.sessionRepo.deleteSessions(ids, tenantId);
  }
  /** 清空会话消息（保留会话本身，/clear 命令用）
   *  同步清理断点：清空后 resume 不应再恢复旧任务历史 */
  clearSessionMessages(id: string): void {
    const tx = this.db.transaction((sessionId: string) => {
      this.assertSessionIdle(sessionId);
      this.db.prepare('DELETE FROM messages WHERE session_id = ?').run(sessionId);
      this.sessionRepo.clearMessageSearch(sessionId);
      this.db.prepare('DELETE FROM agent_checkpoints WHERE session_id = ?').run(sessionId);
    });
    tx(id);
  }

  private assertSessionIdle(id: string): void {
    if (
      this.db.prepare("SELECT 1 FROM runs_v2 WHERE session_id=? AND status IN ('queued','running','waiting_approval','stopping')").get(id)
    )
      throw new Error('该会话有活动任务，请先停止任务');
  }

  // ---------- workspaces ----------

  listWorkspaces(): { id: string; path: string; name: string | null; createdAt: number }[] {
    return this.db.prepare('SELECT id, path, name, created_at AS createdAt FROM workspaces ORDER BY created_at ASC').all() as {
      id: string;
      path: string;
      name: string | null;
      createdAt: number;
    }[];
  }

  addWorkspace(path: string, name?: string): ReturnType<Store['listWorkspaces']>[number] {
    const key = workspacePathKey(path);
    const existing = this.listWorkspaces().find((workspace) => workspacePathKey(workspace.path) === key);
    if (existing) {
      if (name) this.db.prepare('UPDATE workspaces SET name = ? WHERE id = ?').run(name, existing.id);
      return this.listWorkspaces().find((w) => w.id === existing.id) ?? existing;
    }
    const id = randomUUID();
    const createdAt = Date.now();
    this.db.prepare('INSERT INTO workspaces (id, path, created_at, name) VALUES (?,?,?,?)').run(id, path, createdAt, name ?? null);
    return { id, path, name: name ?? null, createdAt };
  }

  countSessionsForWorkspace(workspaceId: string): number {
    return (this.db.prepare('SELECT COUNT(*) AS n FROM sessions WHERE workspace_id = ?').get(workspaceId) as { n: number }).n;
  }

  /** 删除登记项；默认拒绝有会话引用的工作区，force=true 时先解绑再删（保留会话自身路径）。 */
  removeWorkspace(id: string, force = false): boolean {
    const remove = this.db.transaction(() => {
      if (this.countSessionsForWorkspace(id) > 0) {
        if (!force) return false;
        this.db.prepare('UPDATE sessions SET workspace_id = NULL WHERE workspace_id = ?').run(id);
      }
      return this.db.prepare('DELETE FROM workspaces WHERE id = ?').run(id).changes > 0;
    });
    return remove();
  }

  // ---------- messages ----------

  listMessages(sessionId: string): Message[] {
    return this.sessionRepo.listMessages(sessionId);
  }

  listMessagesPage(sessionId: string, limit = 200, before?: MessageCursor): SessionMessagePage {
    return this.sessionRepo.listMessagesPage(sessionId, limit, before);
  }

  addMessage(m: Omit<Message, 'id' | 'createdAt'>): Message {
    return this.sessionRepo.addMessage(m);
  }

  /** 事务化回写：单事务内 delete + 批量 insert（压缩/截断结果持久化用）——
   *  中途失败整体回滚，不再出现「旧消息已清、新消息未写完」的丢历史窗口。 */
  replaceSessionMessages(sessionId: string, messages: Omit<Message, 'id' | 'createdAt' | 'sessionId'>[]): void {
    this.sessionRepo.replaceMessages(sessionId, messages);
  }

  updateMessageTaskVerification(id: string, verification: NonNullable<Message['taskVerification']>): void {
    this.db.prepare('UPDATE messages SET task_verification=? WHERE id=?').run(JSON.stringify(verification), id);
  }

  /** 消息结算回填：assistant 消息经 onHistoryMessage 先入库（保持历史字节一致），
   *  run 结束后再补写 tokens/cost/reasoning（结算时才有的字段）。 */
  updateMessageStats(
    id: string,
    patch: { reasoning?: string; tokensIn?: number; tokensOut?: number; cost?: number; traceId?: string },
  ): void {
    this.sessionRepo.updateMessageStats(id, patch);
  }

  updateMessageContent(id: string, content: string): void {
    this.sessionRepo.updateMessageContent(id, content);
  }

  // ---------- 断点续跑（checkpoint：turn 级自动保存完整历史，resume 从断点继续） ----------

  /** checkpoint 历史尺寸上限（M6）：超长任务（工具密集型可跑数百轮）不能把任意大的
   *  history 无界写进 DB——超过则保留最新 N 条并附截断标记字段。 */
  static readonly MAX_CHECKPOINT_HISTORY = 200;
  /** checkpoint 单行 JSON 上限；超限继续从最早消息裁剪，避免单个会话撑爆 SQLite 页。 */
  static readonly MAX_CHECKPOINT_BYTES = 512 * 1024;
  static readonly CHECKPOINT_RETENTION_MS = 30 * 24 * 60 * 60 * 1000;
  static readonly CHECKPOINT_SCHEMA_VERSION = 1;

  setCheckpointRetentionMs(value: number): void {
    if (Number.isFinite(value)) this.checkpointRetentionMs = Math.max(60_000, Math.floor(value));
  }

  /** 保存会话最新断点（upsert：每会话只保留最新——长任务的恢复点是"最近完成的轮"）
   *  history 必须保存完整字段（role/content/tool_calls/tool_call_id）——恢复时
   *  assistant 的 tool_calls 与 tool 回填必须配对，否则 provider 校验失败。
   *  M6：超上限时保留最新 200 条并附 truncated/originalLength 标记；头部孤儿 tool
   *  回填（配对的 assistant tool_calls 已被截掉）一并丢弃——provider 拒绝无主 tool 消息。 */
  saveCheckpoint(
    sessionId: string,
    turn: number,
    history: { role: string; content: string | null; tool_calls?: unknown; tool_call_id?: string }[],
    runId?: string,
    task?: import('../kernel/task-verifier').TaskContract,
    toolResults?: { name: string; ok: boolean; evidence?: import('../kernel/types').ToolEvidence[] }[],
    costUsd?: number,
    step?: {
      phase: 'turn_end' | 'tool_pending';
      pendingTool?: { name: string; toolCallId: string; sideEffect?: string; argsPreview?: string };
    },
  ): void {
    let kept = history;
    let truncated = false;
    const originalLength = history.length;
    if (history.length > Store.MAX_CHECKPOINT_HISTORY) {
      kept = history.slice(-Store.MAX_CHECKPOINT_HISTORY);
      while (kept.length > 0 && kept[0].role === 'tool') kept = kept.slice(1);
      truncated = true;
    }
    let payload = {
      schemaVersion: Store.CHECKPOINT_SCHEMA_VERSION,
      messages: kept,
      ...(truncated ? { truncated: true, originalLength } : {}),
      ...(task ? { task } : {}),
      ...(toolResults ? { toolResults } : {}),
      ...(costUsd === undefined ? {} : { costUsd }),
      ...(step ? { step } : {}),
    };
    while (JSON.stringify(payload).length > Store.MAX_CHECKPOINT_BYTES && kept.length > 1) {
      kept = kept.slice(1);
      truncated = true;
      payload = {
        schemaVersion: Store.CHECKPOINT_SCHEMA_VERSION,
        messages: kept,
        truncated: true,
        originalLength,
        ...(task ? { task } : {}),
        ...(toolResults ? { toolResults } : {}),
        ...(costUsd === undefined ? {} : { costUsd }),
        ...(step ? { step } : {}),
      };
    }
    this.db
      .prepare(`INSERT INTO agent_checkpoints (session_id, turn, run_id, history, created_at) VALUES (?,?,?,?,?)
                ON CONFLICT(session_id) DO UPDATE SET turn=excluded.turn, run_id=COALESCE(excluded.run_id, agent_checkpoints.run_id), history=excluded.history, created_at=excluded.created_at`)
      .run(sessionId, turn, runId ?? null, JSON.stringify(payload), Date.now());
  }

  /** 读取会话断点（无断点返回 undefined） */
  loadCheckpoint(sessionId: string):
    | {
        schemaVersion: number;
        turn: number;
        runId?: string;
        task?: import('../kernel/task-verifier').TaskContract;
        toolResults?: { name: string; ok: boolean; evidence?: import('../kernel/types').ToolEvidence[] }[];
        costUsd?: number;
        history: { role: string; content: string | null; tool_calls?: unknown; tool_call_id?: string }[];
        createdAt: number;
        truncated?: boolean;
        originalLength?: number;
        step?: {
          phase: 'turn_end' | 'tool_pending';
          pendingTool?: { name: string; toolCallId: string; sideEffect?: string; argsPreview?: string };
        };
      }
    | undefined {
    const r = this.db
      .prepare('SELECT turn, run_id AS runId, history, created_at AS createdAt FROM agent_checkpoints WHERE session_id = ?')
      .get(sessionId) as { turn: number; runId?: string | null; history: string; createdAt: number } | undefined;
    if (!r) return undefined;
    if (Date.now() - r.createdAt > this.checkpointRetentionMs) {
      this.clearCheckpoint(sessionId);
      return undefined;
    }
    try {
      const parsed = JSON.parse(r.history) as unknown;
      // 兼容两种格式：旧格式 history 列直接存消息数组；新格式存 { messages, truncated?, originalLength? }
      if (Array.isArray(parsed))
        return { schemaVersion: 0, turn: r.turn, runId: r.runId ?? undefined, history: parsed, createdAt: r.createdAt };
      const obj = parsed as {
        schemaVersion?: unknown;
        messages?: unknown;
        task?: import('../kernel/task-verifier').TaskContract;
        toolResults?: { name: string; ok: boolean; evidence?: import('../kernel/types').ToolEvidence[] }[];
        costUsd?: number;
        truncated?: boolean;
        originalLength?: number;
        step?: {
          phase: 'turn_end' | 'tool_pending';
          pendingTool?: { name: string; toolCallId: string; sideEffect?: string; argsPreview?: string };
        };
      };
      const schemaVersion = obj?.schemaVersion === undefined ? 1 : obj.schemaVersion;
      if (schemaVersion !== Store.CHECKPOINT_SCHEMA_VERSION) {
        this.clearCheckpoint(sessionId);
        return undefined;
      }
      if (obj && Array.isArray(obj.messages)) {
        return {
          schemaVersion: Store.CHECKPOINT_SCHEMA_VERSION,
          turn: r.turn,
          runId: r.runId ?? undefined,
          task: obj.task,
          toolResults: obj.toolResults,
          costUsd: obj.costUsd,
          history: obj.messages,
          truncated: obj.truncated,
          originalLength: obj.originalLength,
          ...(obj.step ? { step: obj.step } : {}),
          createdAt: r.createdAt,
        };
      }
      return undefined;
    } catch {
      return undefined;
    }
  }

  /** 清除会话断点（任务完成/新任务开始时） */
  clearCheckpoint(sessionId: string): void {
    const tx = this.db.transaction((id: string) => {
      this.db.prepare('DELETE FROM agent_checkpoints WHERE session_id = ?').run(id);
      this.db
        .prepare(
          'DELETE FROM agent_tool_effects WHERE run_id NOT IN (SELECT run_id FROM agent_checkpoints WHERE run_id IS NOT NULL) AND run_id NOT IN (SELECT id FROM runs_v2)',
        )
        .run();
    });
    tx(sessionId);
  }

  peekToolEffect(runId: string, effectKey: string): { state: 'new' | 'done' | 'pending'; result?: import('../kernel/types').ToolResult } {
    const row = this.db.prepare('SELECT status,result FROM agent_tool_effects WHERE run_id=? AND effect_key=?').get(runId, effectKey) as
      | { status: string; result: string | null }
      | undefined;
    if (!row) return { state: 'new' };
    if (row.status === 'done' && row.result) {
      try {
        return { state: 'done', result: JSON.parse(row.result) };
      } catch {
        return { state: 'pending' };
      }
    }
    return { state: 'pending' };
  }

  releaseToolEffect(runId: string, effectKey: string): void {
    this.db.prepare("DELETE FROM agent_tool_effects WHERE run_id=? AND effect_key=? AND status='pending'").run(runId, effectKey);
  }

  claimToolEffect(runId: string, effectKey: string): { state: 'new' | 'done' | 'pending'; result?: import('../kernel/types').ToolResult } {
    const now = Date.now();
    let inserted: { changes: number } = { changes: 0 };
    let row!: { status: string; result: string | null };
    const tx = this.db.transaction(() => {
      inserted = this.db
        .prepare(`INSERT OR IGNORE INTO agent_tool_effects (run_id,effect_key,status,result,created_at,updated_at)
        VALUES (?,?, 'pending', NULL, ?, ?)`)
        .run(runId, effectKey, now, now);
      row = this.db.prepare('SELECT status, result FROM agent_tool_effects WHERE run_id=? AND effect_key=?').get(runId, effectKey) as {
        status: string;
        result: string | null;
      };
    });
    tx();
    if (row.status === 'done' && row.result) {
      try {
        return { state: 'done', result: JSON.parse(row.result) as import('../kernel/types').ToolResult };
      } catch {
        return { state: 'pending' };
      }
    }
    return inserted.changes > 0 ? { state: 'new' } : { state: 'pending' };
  }

  completeToolEffect(runId: string, effectKey: string, result: import('../kernel/types').ToolResult): void {
    this.db
      .prepare(`UPDATE agent_tool_effects SET status='done', result=?, updated_at=? WHERE run_id=? AND effect_key=? AND status='pending'`)
      .run(JSON.stringify(result), Date.now(), runId, effectKey);
  }

  hasPendingToolEffects(runId: string): boolean {
    return !!this.db.prepare("SELECT 1 FROM agent_tool_effects WHERE run_id=? AND status='pending' LIMIT 1").get(runId);
  }

  // ---------- 统计 ----------

  /** 每会话用量聚合（M1 SQL 下推）：stats 页与 chat 端点的会话成本汇总直接
   *  走 GROUP BY，不再逐会话 listMessages 全量拉 content。
   *  truncations = system 注入的截断说明消息计数（与 statsOverview 同口径）；
   *  chars = content 字符数合计（供上下文占用近似估算）。 */
  aggregateSessions(tenantId = 'default'): ReturnType<SqliteTenantRepo['aggregateSessions']> {
    return this.tenantRepo.aggregateSessions(tenantId);
  }

  /** 全局聚合：会话数 / 消息数 / tokens / 成本 / 上下文截断次数（system 注入的截断说明消息计数） */
  statsOverview(tenantId: string = 'default'): {
    sessions: number;
    messages: number;
    tokensIn: number;
    tokensOut: number;
    cost: number;
    truncations: number;
  } {
    const s = this.db.prepare('SELECT COUNT(*) AS n FROM sessions WHERE tenant_id = ?').get(tenantId) as { n: number };
    const m = this.db
      .prepare(`SELECT COUNT(*) AS n,
                  COALESCE(SUM(m.tokens_in), 0) AS tokensIn,
                  COALESCE(SUM(m.tokens_out), 0) AS tokensOut,
                  COALESCE(SUM(m.cost), 0) AS cost,
                  COALESCE(SUM(CASE WHEN m.role = 'system' AND m.content LIKE '%上下文管理%' THEN 1 ELSE 0 END), 0) AS truncations
                FROM messages m JOIN sessions s ON s.id = m.session_id
                WHERE s.tenant_id = ?`)
      .get(tenantId) as Record<string, number>;
    return {
      sessions: s.n,
      messages: m.n,
      tokensIn: m.tokensIn,
      tokensOut: m.tokensOut,
      cost: m.cost,
      truncations: m.truncations,
    };
  }
}
