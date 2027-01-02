/** server/store/sqlite/bootstrap.ts —— SQLite 打开、版本迁移与列级兼容（P5.4） */
import Database from 'better-sqlite3';
import { randomUUID } from 'node:crypto';
import { copyFileSync, existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { encryptPurposeSecret, isPurposeEncrypted } from '../../../kernel/secret-box';
import { ensureTenants, providerPurpose } from '../../db-schema';
import { applyMigrations } from '../../migrations/runner';
import { AUTOMATION_SCHEMA } from '../../automations';
import { EXPERIENCE_SCHEMA } from '../../experience-store';
import { MATERIAL_SCHEMA } from '../../materials';
import { RECOVERY_SCHEDULE_SCHEMA } from '../../schedule-store';
import { RUN_SCHEMA } from '../../run-store';
import { decryptSecret, isEncrypted } from '../../secrets';
import { BASELINE_SCHEMA } from './baseline-schema';

/** 数据库 schema 当前版本；结构变更必须追加不可变迁移文件并同步 manifest。 */
export const DB_SCHEMA_VERSION = 30;

export interface MigrationSources {
  configFile: string;
  pluginDirs: string[];
}

export interface MigrateDatabaseOptions {
  schemaVersion?: number;
  migrationSources?: MigrationSources;
}

export interface ColumnMigrationOptions {
  secretKey?: Buffer;
  markCiphertext: () => void;
  encryptKey: (plain: string, providerId: string) => string;
}

export function openStoreDatabase(dbFile: string): Database.Database {
  const db = new Database(dbFile);
  db.pragma('journal_mode = WAL');
  return db;
}

/**
 * schema 版本化迁移（v15 起为不可变 SQL 迁移）。
 * - 新库：`user_version` 为 0 且无任何用户表 → 顺序应用 manifest 中全部迁移。
 * - 历史库：`user_version` 为 0 但已有用户表 → 先补基线 schema，再应用 manifest 中缺失的迁移。
 * - v15 库：按顺序应用 v16、v17 等后续迁移；已应用文件的 checksum 每次都校验。
 * - 低于最低支持版本：fail-closed 并提示导出/恢复备份。
 * - 更高版本：fail-closed，不猜测降级行为。
 */
export function migrateDatabase(db: Database.Database, dbFile: string, opts: MigrateDatabaseOptions = {}): void {
  const schemaVersion = opts.schemaVersion ?? DB_SCHEMA_VERSION;
  let current = Number(db.pragma('user_version', { simple: true }));
  if (current > schemaVersion) {
    throw new Error(
      `数据库 schema 版本 ${current} 高于本程序支持的 ${schemaVersion}（库来自更新的版本），已拒绝打开以避免破坏数据——请升级程序或恢复备份`,
    );
  }
  const hasData = !!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' LIMIT 1").get();
  if (current === schemaVersion) {
    // 已是最新版本也要校验已应用迁移的 checksum，防止迁移文件被静默改动。
    applyMigrations(db, current, { empty: !hasData });
    return;
  }
  backupBeforeMigration(db, dbFile, current, opts.migrationSources);
  if (current === 0) current = initializeBaseline(db);
  // v24 的排序索引需要 sessions.pinned；历史无版本库可能还没有该列，
  // 在迁移前补一次，不能等迁移后的列级兼容阶段。
  ensureSessionOrderingColumns(db);
  applyPendingMigrations(db, current, schemaVersion, hasData);
}

function backupBeforeMigration(db: Database.Database, dbFile: string, current: number, sources?: MigrationSources): void {
  if (
    dbFile === ':memory:' ||
    !existsSync(dbFile) ||
    !db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' LIMIT 1").get()
  )
    return;
  const backup = `${dbFile}.pre-v2-${Date.now()}-${randomUUID()}.sqlite`;
  db.exec(`VACUUM INTO '${backup.replace(/'/g, "''")}'`);
  if (!sources) return;
  if (existsSync(sources.configFile)) copyFileSync(sources.configFile, `${backup}.config.json`);
  const plugins = sources.pluginDirs.flatMap((directory) =>
    !existsSync(directory)
      ? []
      : readdirSync(directory, { withFileTypes: true })
          .filter((entry) => entry.isDirectory())
          .flatMap((entry) => {
            const path = join(directory, entry.name, 'plugin.json');
            return existsSync(path) ? [{ path, manifest: readFileSync(path, 'utf8') }] : [];
          }),
  );
  writeFileSync(`${backup}.plugins.json`, JSON.stringify({ schemaVersion: current, plugins }, null, 2), 'utf8');
}

function initializeBaseline(db: Database.Database): number {
  // 新库（无表）与历史库（版本号机制引入前建立、已有表）先补齐基线 schema，
  // 基线迁移本身是幂等的 CREATE IF NOT EXISTS，对两者都安全。
  db.transaction(() => {
    db.exec(BASELINE_SCHEMA);
    db.exec(RUN_SCHEMA);
    db.exec(MATERIAL_SCHEMA);
    db.exec(AUTOMATION_SCHEMA);
    db.exec(RECOVERY_SCHEDULE_SCHEMA);
    db.exec(EXPERIENCE_SCHEMA);
    // 已发布的 002_v16 迁移会 ALTER organization_society_tasks_v1，新建库必须先有这张表，
    // 否则 v15→v16 会在 replay 时失败。领域代码已无读写者，表删除留待后续迁移。
    db.exec(`CREATE TABLE IF NOT EXISTS organization_society_tasks_v1 (
      id TEXT PRIMARY KEY,
      tenant_id TEXT NOT NULL,
      project_id TEXT NOT NULL DEFAULT '',
      department_id TEXT,
      status TEXT NOT NULL,
      record TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    )`);
  })();
  db.pragma('user_version = 15');
  return 15;
}

function applyPendingMigrations(db: Database.Database, current: number, schemaVersion: number, hasData: boolean): void {
  const originalVersion = current;
  try {
    const result = applyMigrations(db, current, { empty: !hasData });
    if (result.to !== schemaVersion) {
      throw new Error(`缺少到 schema ${schemaVersion} 的迁移`);
    }
  } catch (err) {
    throw new Error(
      `数据库迁移 ${originalVersion} → ${schemaVersion} 失败，事务已回滚，可从备份恢复: ${err instanceof Error ? err.message : String(err)}`,
    );
  }
}

function ensureSessionOrderingColumns(db: Database.Database): void {
  if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='sessions'").get()) return;
  const columns = db.prepare('PRAGMA table_info(sessions)').all() as { name: string }[];
  if (!columns.some((column) => column.name === 'pinned')) {
    db.exec('ALTER TABLE sessions ADD COLUMN pinned INTEGER NOT NULL DEFAULT 0');
  }
}

function applyProviderAndMessageColumns(db: Database.Database): void {
  // 迁移：providers.protocol 列（协议族，旧库默认 openai 兼容）
  const pCols = db.prepare(`PRAGMA table_info(providers)`).all() as { name: string }[];
  if (!pCols.some((c) => c.name === 'protocol')) {
    db.exec("ALTER TABLE providers ADD COLUMN protocol TEXT NOT NULL DEFAULT 'openai'");
  }
  // 迁移：reasoning 列（旧库无此列）
  const cols = db.prepare(`PRAGMA table_info(messages)`).all() as { name: string }[];
  if (!cols.some((c) => c.name === 'reasoning')) {
    db.exec('ALTER TABLE messages ADD COLUMN reasoning TEXT');
  }
  if (!cols.some((c) => c.name === 'task_verification')) {
    db.exec('ALTER TABLE messages ADD COLUMN task_verification TEXT');
  }
}

function applyRunAndModelColumns(db: Database.Database): void {
  const cpCols = db.prepare('PRAGMA table_info(agent_checkpoints)').all() as { name: string }[];
  if (!cpCols.some((c) => c.name === 'run_id')) db.exec('ALTER TABLE agent_checkpoints ADD COLUMN run_id TEXT');
  const toolCols = db.prepare('PRAGMA table_info(run_tool_calls_v2)').all() as { name: string }[];
  if (!toolCols.some((c) => c.name === 'tool_version')) db.exec('ALTER TABLE run_tool_calls_v2 ADD COLUMN tool_version TEXT');
  if (!toolCols.some((c) => c.name === 'side_effect')) db.exec('ALTER TABLE run_tool_calls_v2 ADD COLUMN side_effect TEXT');
  if (!toolCols.some((c) => c.name === 'side_effect_outcome')) db.exec('ALTER TABLE run_tool_calls_v2 ADD COLUMN side_effect_outcome TEXT');
  const modelCols = db.prepare('PRAGMA table_info(models)').all() as { name: string }[];
  if (!modelCols.some((c) => c.name === 'latency_ms')) db.exec('ALTER TABLE models ADD COLUMN latency_ms INTEGER');
  if (!modelCols.some((c) => c.name === 'privacy_tier')) db.exec('ALTER TABLE models ADD COLUMN privacy_tier TEXT');
  if (!modelCols.some((c) => c.name === 'risk_level')) db.exec('ALTER TABLE models ADD COLUMN risk_level TEXT');
  if (!modelCols.some((c) => c.name === 'cache_profile')) db.exec('ALTER TABLE models ADD COLUMN cache_profile TEXT');
  if (!modelCols.some((c) => c.name === 'compat_profile')) db.exec('ALTER TABLE models ADD COLUMN compat_profile TEXT');
}

function applySessionColumns(db: Database.Database): void {
  const sCols = db.prepare(`PRAGMA table_info(sessions)`).all() as { name: string }[];
  if (!sCols.some((c) => c.name === 'mode')) {
    db.exec("ALTER TABLE sessions ADD COLUMN mode TEXT NOT NULL DEFAULT 'normal'");
  }
  // 迁移：sessions.plan_pending 列（计划模式进度：0 未提出 / 1 待确认 / 2 已确认）
  if (!sCols.some((c) => c.name === 'plan_pending')) {
    db.exec('ALTER TABLE sessions ADD COLUMN plan_pending INTEGER NOT NULL DEFAULT 0');
  }
  // 迁移：sessions.archived / pinned 列（会话管理：归档与置顶标记）
  if (!sCols.some((c) => c.name === 'archived')) {
    db.exec('ALTER TABLE sessions ADD COLUMN archived INTEGER NOT NULL DEFAULT 0');
  }
  if (!sCols.some((c) => c.name === 'pinned')) {
    db.exec('ALTER TABLE sessions ADD COLUMN pinned INTEGER NOT NULL DEFAULT 0');
  }
  // 迁移：sessions.role 列（handoff 角色移交：当前接管角色，空 = 主代理）
  if (!sCols.some((c) => c.name === 'role')) {
    db.exec("ALTER TABLE sessions ADD COLUMN role TEXT NOT NULL DEFAULT ''");
  }
  // 迁移：sessions.provider 列（模型所属 provider id，切模型时持久化）
  if (!sCols.some((c) => c.name === 'provider')) {
    db.exec("ALTER TABLE sessions ADD COLUMN provider TEXT NOT NULL DEFAULT ''");
  }
  // 迁移：sessions.agent_mode 列（极简 / 标准 / 完全访问；缺省标准）
  if (!sCols.some((c) => c.name === 'agent_mode')) {
    db.exec("ALTER TABLE sessions ADD COLUMN agent_mode TEXT NOT NULL DEFAULT 'standard'");
  }
  if (!sCols.some((c) => c.name === 'tenant_id')) {
    db.exec("ALTER TABLE sessions ADD COLUMN tenant_id TEXT NOT NULL DEFAULT 'default'");
  }
  if (!sCols.some((c) => c.name === 'parent_session_id')) {
    db.exec('ALTER TABLE sessions ADD COLUMN parent_session_id TEXT');
  }
  if (!sCols.some((c) => c.name === 'branch_root_id')) {
    db.exec('ALTER TABLE sessions ADD COLUMN branch_root_id TEXT');
  }
  if (!sCols.some((c) => c.name === 'fork_message_id')) {
    db.exec('ALTER TABLE sessions ADD COLUMN fork_message_id TEXT');
  }
  if (!sCols.some((c) => c.name === 'fork_index')) {
    db.exec('ALTER TABLE sessions ADD COLUMN fork_index INTEGER');
  }
  db.exec('CREATE INDEX IF NOT EXISTS idx_sessions_parent ON sessions(parent_session_id)');
}

function applyColumnAdditions(db: Database.Database): void {
  applyProviderAndMessageColumns(db);
  applyRunAndModelColumns(db);
  applySessionColumns(db);
}

function ensureTenantInfrastructure(db: Database.Database): void {
  db.exec('CREATE INDEX IF NOT EXISTS idx_sessions_tenant ON sessions(tenant_id, updated_at DESC)');
  ensureTenants(db);
  db.exec(`CREATE TABLE IF NOT EXISTS api_tokens (
    id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, role TEXT NOT NULL,
    token_hash TEXT NOT NULL UNIQUE, label TEXT,
    created_at INTEGER NOT NULL, expires_at INTEGER, revoked_at INTEGER, last_used_at INTEGER
  )`);
  db.exec('CREATE INDEX IF NOT EXISTS idx_api_tokens_tenant ON api_tokens(tenant_id, created_at)');
  db.exec(`CREATE TABLE IF NOT EXISTS approval_requests (
    id TEXT PRIMARY KEY, session_id TEXT, tenant_id TEXT NOT NULL, name TEXT NOT NULL,
    summary TEXT, args TEXT, created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL,
    decided_at INTEGER, decision TEXT, reason TEXT
  )`);
  db.exec('CREATE INDEX IF NOT EXISTS idx_approval_requests_tenant ON approval_requests(tenant_id, created_at)');
  // Additive schema-9 compatibility for databases created before recovery schedules moved to SQLite.
  db.exec(RECOVERY_SCHEDULE_SCHEMA);
  const tenantCols = db.prepare('PRAGMA table_info(tenants)').all() as { name: string }[];
  if (!tenantCols.some((c) => c.name === 'max_sessions')) {
    db.exec('ALTER TABLE tenants ADD COLUMN max_sessions INTEGER NOT NULL DEFAULT 0');
  }
  if (!tenantCols.some((c) => c.name === 'max_active_runs')) {
    db.exec('ALTER TABLE tenants ADD COLUMN max_active_runs INTEGER NOT NULL DEFAULT 0');
  }
  if (!tenantCols.some((c) => c.name === 'max_cost_usd')) {
    db.exec('ALTER TABLE tenants ADD COLUMN max_cost_usd REAL NOT NULL DEFAULT 0');
  }
  if (!tenantCols.some((c) => c.name === 'max_storage_bytes')) {
    db.exec('ALTER TABLE tenants ADD COLUMN max_storage_bytes INTEGER NOT NULL DEFAULT 0');
  }
  if (!tenantCols.some((c) => c.name === 'max_tool_calls_per_minute')) {
    db.exec('ALTER TABLE tenants ADD COLUMN max_tool_calls_per_minute INTEGER NOT NULL DEFAULT 0');
  }
}

function migrateProviderSecrets(db: Database.Database, opts: ColumnMigrationOptions): void {
  // 凭据迁移：带主密钥首次启动时，已存在的明文 api_key 自动加密落库（幂等）
  if (!opts.secretKey) return;
  const secretKey = opts.secretKey;
  const plainRows = db.prepare('SELECT id, api_key AS apiKey FROM providers').all() as { id: string; apiKey: string }[];
  const upd = db.prepare('UPDATE providers SET api_key = ? WHERE id = ?');
  const migrate = db.transaction((rows: { id: string; apiKey: string }[]) => {
    for (const row of rows) {
      if (!row.apiKey) continue;
      if (isPurposeEncrypted(row.apiKey)) {
        opts.markCiphertext();
        continue;
      }
      if (isEncrypted(row.apiKey)) {
        opts.markCiphertext(); // A7：库里确有密文
        // v1 → v2：把历史全局密钥密文升级为 provider 用途隔离密文（解密失败则保留原值）
        try {
          const plain = decryptSecret(row.apiKey, secretKey);
          upd.run(encryptPurposeSecret(plain, secretKey, providerPurpose(row.id)), row.id);
        } catch {
          /* 保留原密文，由 keyBroken 状态暴露 */
        }
        continue;
      }
      upd.run(opts.encryptKey(row.apiKey, row.id), row.id);
    }
  });
  migrate(plainRows);
  if (plainRows.some((r) => r.apiKey && !isPurposeEncrypted(r.apiKey))) {
    console.log('[store] 已迁移 provider 凭据为用途隔离加密存储');
  }
}

/** 列级幂等迁移与凭据加密迁移（migrate 版本推进之后执行，兼容旧库增列） */
export function applyColumnMigrations(db: Database.Database, opts: ColumnMigrationOptions): void {
  applyColumnAdditions(db);
  ensureTenantInfrastructure(db);
  migrateProviderSecrets(db, opts);
}
