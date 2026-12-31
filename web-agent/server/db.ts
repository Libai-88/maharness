/**
 * server/db.ts —— SQLite 持久化门面（better-sqlite3，同步 API，零配置）
 * ADR 0007：SQL 下沉至 server/store/sqlite/* 仓储，Store 只负责连接生命周期、schema 迁移装配与薄委托门面。
 */
import { type ModelRow, type ProviderRow } from './db-schema';
import type { AuthorizationAuditPage, AuthorizationAuditQuery, AuthorizationAuditRow, AuthorizationAuditStats } from './store/audit-types';
export * from './db-schema';
import type Database from 'better-sqlite3';
import { appendAuditEntry, auditStats, listAuditPage, listAuditRows, runAuditRetention } from './store/audit-repo';
import type { AuditRetentionPolicy, AuditRetentionPreview } from './store/audit-retention';
import type { Message, Session } from '../kernel/types';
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
import { SqliteTenantRepo, type TenantQuotaPatch } from './store/sqlite/tenants';
import {
  CHECKPOINT_DEFAULT_RETENTION_MS,
  CHECKPOINT_MAX_BYTES,
  CHECKPOINT_MAX_HISTORY,
  CHECKPOINT_SCHEMA_VERSION,
} from './store/sqlite/checkpoints';
import { ProviderKeyVault } from './store/sqlite/key-vault';
import { StoreFacadeBase } from './store/store-facade-base';
import {
  applyColumnMigrations,
  DB_SCHEMA_VERSION as STORE_SCHEMA_VERSION,
  migrateDatabase,
  openStoreDatabase,
} from './store/sqlite/bootstrap';
import { autoMaintain as runAutoMaintain, BACKUP_KEEP as STORE_BACKUP_KEEP, listBackups as readBackups } from './store/sqlite/backup';
import { databaseStats as readDatabaseStats } from './db-maintenance';
export { hasEncryptedProviderKeys } from './provider-key-probe';

export class Store extends StoreFacadeBase {
  private db: Database.Database;

  readonly runs: RunRepository;

  readonly materials: MaterialRepository;

  readonly automations: AutomationRepository;

  readonly schedules: ScheduleRepository;

  readonly experience: ExperienceRepository;

  readonly evidence: EvidenceRepository;

  readonly cards: CardsRepository;

  readonly coding: CodingRepository;

  private readonly providerRepo: SqliteProviderRepo;

  private readonly modelRepo: SqliteModelRepo;

  private readonly sessionRepo: SqliteSessionRepo;

  private readonly tenantRepo: SqliteTenantRepo;

  get schemaVersion(): number {
    return Number(this.db.pragma('user_version', { simple: true }));
  }
  constructor(
    dbFile: string,
    opts: {
      secretKey?: Buffer;
      masterKey?: SecretKeyInfo;
      checkpointRetentionMs?: number;
      migrationSources?: { configFile: string; pluginDirs: string[] };
    } = {},
  ) {
    super();
    this.keyVault = new ProviderKeyVault(opts.secretKey, opts.masterKey);
    const retention = opts.checkpointRetentionMs ?? CHECKPOINT_DEFAULT_RETENTION_MS;
    this.checkpointRetentionMs = Number.isFinite(retention) ? Math.max(60_000, Math.floor(retention)) : CHECKPOINT_DEFAULT_RETENTION_MS;
    this.db = openStoreDatabase(dbFile);
    this.checkpointRetentionMs = Number.isFinite(retention) ? Math.max(60_000, Math.floor(retention)) : CHECKPOINT_DEFAULT_RETENTION_MS;
    this.initFacadeRepos(this.db);
    try {
      migrateDatabase(this.db, dbFile, {
        schemaVersion: Store.DB_SCHEMA_VERSION,
        migrationSources: opts.migrationSources,
      });
      applyColumnMigrations(this.db, {
        secretKey: opts.secretKey,
        markCiphertext: () => this.keyVault.markCiphertext(),
        encryptKey: (plain, providerId) => this.keyVault.encryptKey(plain, providerId),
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
      decrypt: (blob, id) => this.keyVault.decryptKey(blob, id),
      encrypt: (plain, id) => this.keyVault.encryptKey(plain, id),
      withKeyState: (row) => this.keyVault.withKeyState(row),
      forget: (id) => this.keyVault.forget(id),
    });
    this.modelRepo = new SqliteModelRepo(this.db);
    this.sessionRepo = new SqliteSessionRepo(this.db, { assertIdle: (id) => this.assertSessionIdle(id) });
    this.tenantRepo = new SqliteTenantRepo(this.db);
    this.experience.interruptRunning();
  }

  integrityCheck(): string[] {
    const rows = this.db.pragma('integrity_check') as { integrity_check: string }[];
    return rows.map((r) => r.integrity_check).filter((r) => r !== 'ok');
  }

  vacuum(): void {
    try {
      this.db.pragma('wal_checkpoint(TRUNCATE)');
    } catch {
      /* 只读连接等场景下失败不致命 */
    }
  }

  backupTo(targetFile: string): Promise<void> {
    return this.db.backup(targetFile) as unknown as Promise<void>;
  }

  maintenanceStats(dbFile: string): ReturnType<typeof readDatabaseStats> {
    return readDatabaseStats(this.db, dbFile);
  }

  static readonly DB_SCHEMA_VERSION = STORE_SCHEMA_VERSION;

  static readonly BACKUP_KEEP = STORE_BACKUP_KEEP;

  static autoMaintain(dbFile: string): void {
    runAutoMaintain(dbFile, Store.BACKUP_KEEP);
  }

  static listBackups(dbFile: string): { name: string; sizeBytes: number; modifiedAt: number }[] {
    return readBackups(dbFile);
  }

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

  listModels(providerId?: string): ModelRow[] {
    return this.modelRepo.listModels(providerId);
  }

  upsertModel(m: Parameters<SqliteModelRepo['upsertModel']>[0]): void {
    this.modelRepo.upsertModel(m);
  }

  updateModel(m: Parameters<SqliteModelRepo['updateModel']>[0], expectedUpdatedAt: number): void {
    this.modelRepo.updateModel(m, expectedUpdatedAt);
  }

  upsertModels(models: Parameters<SqliteModelRepo['upsertModels']>[0]): void {
    this.modelRepo.upsertModels(models);
  }

  deleteModel(providerId: string, modelId: string): void {
    this.modelRepo.deleteModel(providerId, modelId);
  }

  getTenant(id: string): ReturnType<SqliteTenantRepo['getTenant']> {
    return this.tenantRepo.getTenant(id);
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

  deleteSession(id: string): void {
    this.deleteSessions([id]);
  }

  deleteSessions(ids: string[], tenantId?: string): number {
    return this.sessionRepo.deleteSessions(ids, tenantId);
  }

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

  listMessages(sessionId: string): Message[] {
    return this.sessionRepo.listMessages(sessionId);
  }

  listMessagesPage(sessionId: string, limit = 200, before?: MessageCursor): SessionMessagePage {
    return this.sessionRepo.listMessagesPage(sessionId, limit, before);
  }

  addMessage(m: Omit<Message, 'id' | 'createdAt'>): Message {
    return this.sessionRepo.addMessage(m);
  }

  replaceSessionMessages(sessionId: string, messages: Omit<Message, 'id' | 'createdAt' | 'sessionId'>[]): void {
    this.sessionRepo.replaceMessages(sessionId, messages);
  }

  updateMessageTaskVerification(id: string, verification: NonNullable<Message['taskVerification']>): void {
    this.db.prepare('UPDATE messages SET task_verification=? WHERE id=?').run(JSON.stringify(verification), id);
  }

  updateMessageStats(
    id: string,
    patch: { reasoning?: string; tokensIn?: number; tokensOut?: number; cost?: number; traceId?: string },
  ): void {
    this.sessionRepo.updateMessageStats(id, patch);
  }

  updateMessageContent(id: string, content: string): void {
    this.sessionRepo.updateMessageContent(id, content);
  }

  static readonly MAX_CHECKPOINT_HISTORY = CHECKPOINT_MAX_HISTORY;

  static readonly MAX_CHECKPOINT_BYTES = CHECKPOINT_MAX_BYTES;

  static readonly CHECKPOINT_RETENTION_MS = CHECKPOINT_DEFAULT_RETENTION_MS;

  static readonly CHECKPOINT_SCHEMA_VERSION = CHECKPOINT_SCHEMA_VERSION;

  aggregateSessions(tenantId = 'default'): ReturnType<SqliteTenantRepo['aggregateSessions']> {
    return this.tenantRepo.aggregateSessions(tenantId);
  }

  listTenants() {
    return this.tenantRepo.listTenants();
  }

  hasTenant(id: string): boolean {
    return this.tenantRepo.hasTenant(id);
  }

  createTenant(
    id: string,
    name: string,
    maxSessions = 0,
    maxActiveRuns = 0,
    maxCostUsd = 0,
    maxStorageBytes = 0,
    maxToolCallsPerMinute = 0,
  ) {
    return this.tenantRepo.createTenant(id, name, maxSessions, maxActiveRuns, maxCostUsd, maxStorageBytes, maxToolCallsPerMinute);
  }

  updateTenantQuotas(id: string, patch: TenantQuotaPatch): ReturnType<Store['getTenant']> {
    return this.tenantRepo.updateTenantQuotas(id, patch);
  }

  statsOverview(tenantId: string = 'default') {
    return this.tenantRepo.statsOverview(tenantId);
  }
}
