// ui/e2e/backup-fixture.ts —— 设置页「备份与恢复」E2E 假数据（仅用于前端交互与可访问性验证）。
import type {
  MaintenanceBackup,
  MaintenanceBackupVerify,
  MaintenanceDatabaseUsage,
  MaintenanceDbStatus,
  MaintenanceMigrationSummary,
  MaintenanceRestoreHistory,
  MaintenanceStorageReport,
} from '../src/generated/contracts';

const NOW = Date.UTC(2026, 11, 27, 8, 0, 0);

function buildBackups(): MaintenanceBackup[] {
  return [
    { name: 'agent-2026-12-27T07-30-00-000-manual.db', kind: 'manual', sizeBytes: 2_097_152, modifiedAt: NOW - 30 * 60_000 },
    { name: 'agent-2026-12-27T03-00-00-000-auto.db', kind: 'auto', sizeBytes: 1_900_000, modifiedAt: NOW - 5 * 3_600_000 },
    {
      name: 'agent-2026-12-26T20-00-00-000-pre-restore.db',
      kind: 'pre-restore',
      sizeBytes: 1_800_000,
      modifiedAt: NOW - 12 * 3_600_000,
    },
  ];
}

function buildRestoreHistory(): MaintenanceRestoreHistory[] {
  return [
    {
      status: 'applied',
      backupName: 'agent-2026-12-26T19-00-00-000-manual.db',
      safetyBackup: 'agent-2026-12-26T20-00-00-000-pre-restore.db',
      schemaVersion: 30,
      sha256: 'a'.repeat(64),
      at: NOW - 12 * 3_600_000,
    },
  ];
}

function buildMigrationBackups(): MaintenanceMigrationSummary {
  const item = {
    name: 'agent.db.pre-v2-1700000000000-legacy.sqlite',
    sizeBytes: 1_500_000,
    modifiedAt: NOW - 24 * 3_600_000,
    hasConfig: true,
    hasPlugins: false,
  };
  return { count: 1, totalBytes: 1_500_000, latest: item, items: [item] };
}

function buildDatabase(): MaintenanceDatabaseUsage {
  return {
    sizeBytes: 2_200_000,
    walBytes: 32_768,
    pageSize: 4096,
    pageCount: 538,
    freelistCount: 4,
    reclaimableBytes: 16_384,
    tables: [
      { name: 'messages', bytes: 1_200_000 },
      { name: 'sessions', bytes: 600_000 },
      { name: 'events', bytes: 200_000 },
    ],
  };
}

function buildStorage(): MaintenanceStorageReport {
  return {
    dataDir: 'D:/maharness/data',
    totalBytes: 8_600_000,
    categories: [
      { key: 'database', bytes: 2_200_000, files: 3 },
      { key: 'backups', bytes: 5_800_000, files: 3 },
      { key: 'tenant-backups', bytes: 0, files: 0 },
      { key: 'migration-backups', bytes: 1_500_000, files: 2 },
      { key: 'other', bytes: 600_000, files: 5 },
    ],
    topEntries: [
      { name: 'backups', bytes: 5_800_000, files: 3, directory: true },
      { name: 'agent.db', bytes: 2_200_000, files: 1, directory: false },
      { name: 'agent.db.pre-v2-1700000000000-legacy.sqlite', bytes: 1_500_000, files: 1, directory: false },
    ],
    disk: {
      status: 'ok',
      totalBytes: 512 * 1024 * 1024 * 1024,
      freeBytes: 256 * 1024 * 1024 * 1024,
      freePercent: 50,
      thresholds: { warningFreePercent: 15, criticalFreePercent: 5 },
    },
  };
}

export function backupCenterFixture(): MaintenanceDbStatus {
  return {
    schemaVersion: 30,
    latestSchemaVersion: 30,
    integrityOk: true,
    issues: [],
    backups: buildBackups(),
    pendingRestore: null,
    lastRestore: null,
    restoreHistory: buildRestoreHistory(),
    migrationBackups: buildMigrationBackups(),
    backupPolicy: { autoKeep: 7, manualKeep: 10, safetyKeep: 5 },
    database: buildDatabase(),
    storage: buildStorage(),
  };
}

export function backupVerifyFixture(name: string): MaintenanceBackupVerify {
  const fixture = backupCenterFixture();
  const backup = fixture.backups.find((item) => item.name === name) ?? fixture.backups[0];
  return {
    ok: true,
    name: backup.name,
    kind: backup.kind,
    sizeBytes: backup.sizeBytes,
    modifiedAt: backup.modifiedAt,
    schemaVersion: 30,
    issues: [],
    checksum: 'b'.repeat(64),
    tables: 12,
    sessions: 4,
    messages: 18,
  };
}
