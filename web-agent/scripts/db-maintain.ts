/**
 * scripts/db-maintain.ts —— 显式数据库维护入口。
 *
 *   npm run db:maintain -- [--db data/agent.db] [--retention-days 30] [--keep-runs 20]
 *   npm run db:maintain -- --apply [--vacuum] [--backup path]
 *   npm run db:maintain -- --report data/backups/maintain-latest.json --quiet
 *
 * 默认 dry-run，只输出候选和体积；--apply 先备份，再删运行明细；--vacuum 额外回收空闲页。
 * --report 把同一份 JSON 报告落盘（计划任务/日志审计），--quiet 只写文件不刷屏。
 * 服务运行中不要执行 --apply/--vacuum：SQLite 会在锁冲突时拒绝。
 */
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import Database from 'better-sqlite3';
import {
  applyRunMaintenance,
  auditOrphans,
  backupDatabase,
  databaseStats,
  planRunMaintenance,
  vacuumDatabase,
  verifyDatabaseFile,
} from '../server/db-maintenance';

const args = process.argv.slice(2);
const root = resolve(import.meta.dirname, '..');

function flagValue(flag: string): string | undefined {
  const index = args.indexOf(flag);
  return index >= 0 ? args[index + 1] : undefined;
}

function hasFlag(flag: string): boolean {
  return args.includes(flag);
}

function numberFlag(flag: string, fallback: number, min: number): number {
  const raw = flagValue(flag);
  if (raw === undefined) return fallback;
  const value = Number(raw);
  if (!Number.isFinite(value) || value < min) throw new Error(`${flag} 必须是 >= ${min} 的数字`);
  return Math.trunc(value);
}

interface CliOptions {
  dbPath: string;
  apply: boolean;
  vacuum: boolean;
  retentionDays: number;
  keepRuns: number;
  backupPath: string;
  reportPath?: string;
  quiet: boolean;
}

function readOptions(): CliOptions {
  const dbPath = resolve(root, flagValue('--db') ?? 'data/agent.db');
  if (!existsSync(dbPath)) throw new Error(`数据库不存在: ${dbPath}`);
  const apply = hasFlag('--apply');
  const vacuum = hasFlag('--vacuum');
  if (vacuum && !apply) throw new Error('--vacuum 必须与 --apply 一起使用');
  const report = flagValue('--report');
  const backupPath = resolve(
    root,
    flagValue('--backup') ?? `data/backups/agent-maintain-${new Date().toISOString().replace(/[:.]/g, '-')}.db`,
  );
  const reportPath = report ? resolve(root, report) : undefined;
  if (reportPath && (reportPath === dbPath || reportPath === backupPath)) {
    throw new Error('--report 不能与数据库或备份路径相同');
  }
  return {
    dbPath,
    apply,
    vacuum,
    retentionDays: numberFlag('--retention-days', 30, 0),
    keepRuns: numberFlag('--keep-runs', 20, 0),
    backupPath,
    reportPath,
    quiet: hasFlag('--quiet'),
  };
}

function integrityErrors(db: Database.Database): string[] {
  return (db.pragma('integrity_check') as { integrity_check: string }[]).map((row) => row.integrity_check).filter((row) => row !== 'ok');
}

async function run(options: CliOptions): Promise<Record<string, unknown>> {
  const db = new Database(options.dbPath);
  db.pragma('busy_timeout = 5000');
  try {
    const before = databaseStats(db, options.dbPath);
    const plan = planRunMaintenance(db, { retentionDays: options.retentionDays, keepRuns: options.keepRuns });
    let backup: string | undefined;
    let pruned: ReturnType<typeof applyRunMaintenance> | undefined;
    let integrity: string[] = [];

    if (options.apply) {
      await backupDatabase(db, options.backupPath);
      const backupErrors = verifyDatabaseFile(options.backupPath, Database);
      if (backupErrors.length) throw new Error(`备份校验失败: ${backupErrors.join('; ')}`);
      backup = options.backupPath;
      pruned = applyRunMaintenance(db, plan);
      if (options.vacuum) vacuumDatabase(db);
      integrity = integrityErrors(db);
      if (integrity.length) throw new Error(`清理后完整性校验失败: ${integrity.join('; ')}`);
    }

    return {
      db: options.dbPath,
      mode: options.apply ? (options.vacuum ? 'apply+vacuum' : 'apply') : 'dry-run',
      retentionDays: options.retentionDays,
      keepRuns: options.keepRuns,
      cutoff: new Date(plan.cutoff).toISOString(),
      backup: backup ?? null,
      before,
      after: options.apply ? databaseStats(db, options.dbPath) : before,
      plan: {
        completedRuns: plan.completedRuns,
        candidateRuns: plan.candidates.length,
        candidates: plan.candidates,
        exclusions: plan.exclusions,
      },
      orphans: auditOrphans(db),
      pruned: pruned ?? null,
      integrity: options.apply ? (integrity.length ? integrity : 'ok') : 'not-run',
    };
  } finally {
    db.close();
  }
}

async function main(): Promise<void> {
  const startedAt = Date.now();
  const options = readOptions();
  const result = await run(options);
  const report = {
    ok: true,
    generatedAt: new Date(startedAt).toISOString(),
    durationMs: Date.now() - startedAt,
    ...result,
  };
  const text = JSON.stringify(report, null, 2);
  if (options.reportPath) {
    mkdirSync(dirname(options.reportPath), { recursive: true });
    writeFileSync(options.reportPath, `${text}\n`, 'utf8');
  }
  if (!options.quiet) console.log(text);
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
});
