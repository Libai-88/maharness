/**
 * server/db-maintenance.ts —— SQLite 体积治理与运行明细保留。
 *
 * 维护动作永远是显式的：聊天/启动路径不调用这里。CLI 默认 dry-run，
 * 只有 `db:maintain --apply` 才会写库；VACUUM 还需要再加 `--vacuum`。
 */
import { existsSync, mkdirSync, statSync } from 'node:fs';
import { dirname } from 'node:path';
import type Database from 'better-sqlite3';

/** 这些表的行只服务于运行过程回放/恢复，保留窗口外可以清理。 */
const RUN_DETAIL_TABLES = [
  'run_events_v2',
  'run_model_inputs_v2',
  'run_model_calls_v2',
  'run_tool_calls_v2',
  'run_messages_v2',
  'run_history_v2',
  'run_materials_v1',
  'run_artifacts_v2',
  'run_checkpoints_v2',
  'run_plugins_v2',
  'run_budget_reservations_v2',
  'run_token_reservations_v2',
  'agent_tool_effects',
] as const;

const ACTIVE_STATUSES = ['queued', 'running', 'waiting_approval', 'stopping'] as const;
const TERMINAL_PRUNABLE_STATUS = 'completed';

interface RunMaintenanceOptions {
  retentionDays: number;
  keepRuns: number;
  now?: number;
}

interface RunMaintenanceCandidate {
  id: string;
  sessionId: string;
  updatedAt: number;
}

interface RunMaintenancePlan {
  cutoff: number;
  completedRuns: number;
  candidates: RunMaintenanceCandidate[];
  exclusions: {
    recentPerSession: number;
    activeRecovery: number;
    checkpoint: number;
    activeParent: number;
    invalidTimestamp: number;
    alreadyPruned: number;
  };
}

interface DatabaseTableStat {
  name: string;
  bytes: number;
}

interface DatabaseStats {
  sizeBytes: number;
  pageSize: number;
  pageCount: number;
  freelistCount: number;
  reclaimableBytes: number;
  tables: DatabaseTableStat[];
  counts: Record<string, number>;
}

interface RunPruneResult {
  runs: number;
  rows: Record<string, number>;
}

export interface OrphanAudit {
  /** 明确应该随会话删除的引用；为 0 才健康。 */
  actionable: {
    approvalRequests: number;
    recoveryJobs: number;
  };
  /** 审计记录允许保留，只提示引用悬空，不自动清理。 */
  informational: {
    automationRunRefs: number;
    organizationContractRunRefs: number;
  };
}

function countIfTable(db: Database.Database, table: string, sql: string): number {
  if (!tableExists(db, table)) return 0;
  return Number((db.prepare(sql).get() as { n: number }).n);
}

/** 只读巡检：区分应清理的会话引用与会保留的审计悬空引用。 */
export function auditOrphans(db: Database.Database): OrphanAudit {
  return {
    actionable: {
      approvalRequests: countIfTable(
        db,
        'approval_requests',
        `SELECT COUNT(*) AS n FROM approval_requests a
         LEFT JOIN sessions s ON s.id = a.session_id
         WHERE a.session_id IS NOT NULL AND s.id IS NULL`,
      ),
      recoveryJobs: countIfTable(
        db,
        'scheduled_recovery_jobs_v3',
        `SELECT COUNT(*) AS n FROM scheduled_recovery_jobs_v3 j
         LEFT JOIN sessions s ON s.id = j.session_id
         WHERE s.id IS NULL`,
      ),
    },
    informational: {
      automationRunRefs: countIfTable(
        db,
        'automation_occurrences_v3',
        `SELECT COUNT(*) AS n FROM automation_occurrences_v3 o
         LEFT JOIN runs_v2 r ON r.id = o.run_id
         WHERE o.run_id IS NOT NULL AND r.id IS NULL`,
      ),
      organizationContractRunRefs: countIfTable(
        db,
        'organization_contracts_v1',
        `SELECT COUNT(*) AS n FROM organization_contracts_v1 c
         LEFT JOIN runs_v2 r ON r.id = c.run_id
         WHERE c.run_id IS NOT NULL AND r.id IS NULL`,
      ),
    },
  };
}

function tableExists(db: Database.Database, name: string): boolean {
  return !!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(name);
}

function placeholders(count: number): string {
  return Array.from({ length: count }, () => '?').join(',');
}

function chunk<T>(items: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let index = 0; index < items.length; index += size) out.push(items.slice(index, index + size));
  return out;
}

/** 读取可重复的体积/行数快照；dbstat 不可用时降级为 page_count/freelist。 */
export function databaseStats(db: Database.Database, dbPath?: string): DatabaseStats {
  const pageSize = Number(db.pragma('page_size', { simple: true }));
  const pageCount = Number(db.pragma('page_count', { simple: true }));
  const freelistCount = Number(db.pragma('freelist_count', { simple: true }));
  let tables: DatabaseTableStat[] = [];
  try {
    tables = (
      db.prepare('SELECT name, SUM(pgsize) AS bytes FROM dbstat GROUP BY name ORDER BY bytes DESC').all() as {
        name: string;
        bytes: number;
      }[]
    ).map((row) => ({ name: row.name, bytes: Number(row.bytes) }));
  } catch {
    // 某些 SQLite 构建没有 SQLITE_ENABLE_DBSTAT_VTAB；主报告仍可用。
  }
  const counts: Record<string, number> = {};
  for (const table of RUN_DETAIL_TABLES) {
    if (!tableExists(db, table)) continue;
    counts[table] = Number((db.prepare(`SELECT COUNT(*) AS n FROM "${table}"`).get() as { n: number }).n);
  }
  return {
    sizeBytes: dbPath && existsSync(dbPath) ? statSync(dbPath).size : 0,
    pageSize,
    pageCount,
    freelistCount,
    reclaimableBytes: pageSize * freelistCount,
    tables,
    counts,
  };
}

interface CompletedRunRow {
  id: string;
  sessionId: string;
  updatedAt: number | null;
  prunedAt: number | null;
}

interface MaintenanceRefs {
  recovery: Set<string>;
  checkpoint: Set<string>;
  activeParent: Set<string>;
}

type ExclusionKey = keyof RunMaintenancePlan['exclusions'];

function loadMaintenanceRefs(db: Database.Database): MaintenanceRefs {
  const recovery = new Set(
    (
      db
        .prepare(`SELECT run_id AS id FROM scheduled_recovery_jobs_v3 WHERE run_id IS NOT NULL AND state IN ('pending','running')`)
        .all() as { id: string }[]
    ).map((row) => row.id),
  );
  const checkpoint = new Set(
    (db.prepare('SELECT run_id AS id FROM agent_checkpoints WHERE run_id IS NOT NULL').all() as { id: string }[]).map((row) => row.id),
  );
  const activeParent = new Set(
    (
      db
        .prepare(
          `SELECT DISTINCT parent_id AS id FROM runs_v2 WHERE parent_id IS NOT NULL AND status IN (${placeholders(ACTIVE_STATUSES.length)})`,
        )
        .all(...ACTIVE_STATUSES) as { id: string }[]
    ).map((row) => row.id),
  );
  return { recovery, checkpoint, activeParent };
}

function exclusionReason(
  run: CompletedRunRow,
  index: number,
  keepRuns: number,
  cutoff: number,
  refs: MaintenanceRefs,
): ExclusionKey | null {
  if (index < Math.max(0, keepRuns)) return 'recentPerSession';
  if (run.updatedAt === null || !Number.isFinite(run.updatedAt)) return 'invalidTimestamp';
  if (run.prunedAt !== null) return 'alreadyPruned';
  if (run.updatedAt >= cutoff) return null;
  if (refs.recovery.has(run.id)) return 'activeRecovery';
  if (refs.checkpoint.has(run.id)) return 'checkpoint';
  if (refs.activeParent.has(run.id)) return 'activeParent';
  return null;
}

function selectCandidates(
  bySession: Map<string, CompletedRunRow[]>,
  options: RunMaintenanceOptions,
  refs: MaintenanceRefs,
  cutoff: number,
): Pick<RunMaintenancePlan, 'candidates' | 'exclusions'> {
  const exclusions: RunMaintenancePlan['exclusions'] = {
    recentPerSession: 0,
    activeRecovery: 0,
    checkpoint: 0,
    activeParent: 0,
    invalidTimestamp: 0,
    alreadyPruned: 0,
  };
  const candidates: RunMaintenanceCandidate[] = [];
  for (const sessionRuns of bySession.values()) {
    sessionRuns.sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0) || b.id.localeCompare(a.id));
    for (const [index, run] of sessionRuns.entries()) {
      const reason = exclusionReason(run, index, options.keepRuns, cutoff, refs);
      if (reason) {
        exclusions[reason]++;
        continue;
      }
      if (run.updatedAt !== null) candidates.push({ id: run.id, sessionId: run.sessionId, updatedAt: run.updatedAt });
    }
  }
  return { candidates, exclusions };
}

/**
 * 只规划 completed run：
 * - 超过 retentionDays 且不在每个会话最近 keepRuns 次内；
 * - 跳过恢复任务/当前 checkpoint/仍有活跃子运行的 run。
 * 不删 runs_v2 审计行，只删它的重明细。
 */
export function planRunMaintenance(db: Database.Database, options: RunMaintenanceOptions): RunMaintenancePlan {
  const now = options.now ?? Date.now();
  const cutoff = now - Math.max(0, options.retentionDays) * 86_400_000;
  const rows = db
    .prepare(`
      SELECT id, session_id AS sessionId, status,
             CASE WHEN json_valid(record) THEN CAST(json_extract(record, '$.updatedAt') AS INTEGER) END AS updatedAt,
             CASE WHEN json_valid(record) THEN CAST(json_extract(record, '$.prunedAt') AS INTEGER) END AS prunedAt
      FROM runs_v2
      WHERE status = '${TERMINAL_PRUNABLE_STATUS}'
    `)
    .all() as CompletedRunRow[];

  const bySession = new Map<string, CompletedRunRow[]>();
  for (const row of rows) {
    const list = bySession.get(row.sessionId) ?? [];
    list.push(row);
    bySession.set(row.sessionId, list);
  }
  const refs = loadMaintenanceRefs(db);
  const { candidates, exclusions } = selectCandidates(bySession, options, refs, cutoff);
  candidates.sort((a, b) => a.updatedAt - b.updatedAt || a.id.localeCompare(b.id));
  return { cutoff, completedRuns: rows.length, candidates, exclusions };
}

/** 在单事务里删明细并给 runs_v2.record 写 prunedAt；runs_v2 行本身保留。 */
export function applyRunMaintenance(db: Database.Database, plan: RunMaintenancePlan): RunPruneResult {
  const ids = plan.candidates.map((run) => run.id);
  const result: RunPruneResult = { runs: ids.length, rows: {} };
  if (ids.length === 0) return result;

  const apply = db.transaction(() => {
    for (const table of RUN_DETAIL_TABLES) {
      if (!tableExists(db, table)) continue;
      let deleted = 0;
      const reservation = table === 'run_budget_reservations_v2' || table === 'run_token_reservations_v2';
      for (const part of chunk(ids, 400)) {
        const statement = reservation
          ? `DELETE FROM "${table}" WHERE run_id IN (${placeholders(part.length)}) OR parent_id IN (${placeholders(part.length)})`
          : `DELETE FROM "${table}" WHERE run_id IN (${placeholders(part.length)})`;
        const params = reservation ? [...part, ...part] : part;
        deleted += db.prepare(statement).run(...params).changes;
      }
      result.rows[table] = deleted;
    }
    const prunedAt = Date.now();
    const mark = db.prepare("UPDATE runs_v2 SET record = json_set(record, '$.prunedAt', ?) WHERE id = ? AND json_valid(record)");
    for (const id of ids) mark.run(prunedAt, id);
  });
  apply();
  return result;
}

/** 校验一个备份文件的完整性；返回错误清单（空 = 通过）。 */
export function verifyDatabaseFile(path: string, DatabaseCtor: typeof Database): string[] {
  const db = new DatabaseCtor(path, { readonly: true });
  try {
    return (db.pragma('integrity_check') as { integrity_check: string }[]).map((row) => row.integrity_check).filter((row) => row !== 'ok');
  } finally {
    db.close();
  }
}

/** better-sqlite3 的在线备份 API；不阻塞普通读，但仍建议服务空闲时执行。 */
export async function backupDatabase(db: Database.Database, targetPath: string): Promise<void> {
  mkdirSync(dirname(targetPath), { recursive: true });
  if (existsSync(targetPath)) throw new Error(`备份目标已存在: ${targetPath}`);
  await db.backup(targetPath);
}

/** 截断 WAL 后执行 VACUUM；调用方必须先确保没有活跃写入。 */
export function vacuumDatabase(db: Database.Database): void {
  const checkpoint = db.pragma('wal_checkpoint(TRUNCATE)') as { busy: number; log: number; checkpointed: number }[];
  const busy = checkpoint[0]?.busy ?? 0;
  if (busy) throw new Error('WAL checkpoint 被其他连接占用，请停止服务后重试');
  db.exec('VACUUM');
  db.pragma('optimize');
}
