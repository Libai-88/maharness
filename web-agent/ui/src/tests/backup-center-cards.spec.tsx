import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { backupApi } from '../backup-api';
import BackupCenterSection from '../components/backup-center/BackupCenterSection';
import type { MaintenanceBackup, MaintenanceBackupVerify, MaintenanceDbStatus } from '../generated/contracts';

vi.mock('../backup-api', () => ({
  backupApi: {
    status: vi.fn(),
    create: vi.fn(),
    verify: vi.fn(),
    remove: vi.fn(),
    stageRestore: vi.fn(),
    cancelRestore: vi.fn(),
    download: vi.fn(),
  },
}));

const NOW = Date.UTC(2026, 11, 27, 8, 0, 0);
const MANUAL = 'agent-2026-12-27T07-30-00-000-manual.db';
const AUTO = 'agent-2026-12-27T03-00-00-000-auto.db';
const SAFETY = 'agent-2026-12-26T20-00-00-000-pre-restore.db';

function backup(name: string, kind: MaintenanceBackup['kind'], sizeBytes = 2_000_000): MaintenanceBackup {
  return { name, kind, sizeBytes, modifiedAt: NOW - 60_000 };
}

function makeStatus(): MaintenanceDbStatus {
  return {
    schemaVersion: 30,
    latestSchemaVersion: 30,
    integrityOk: true,
    issues: [],
    backups: [backup(MANUAL, 'manual'), backup(AUTO, 'auto'), backup(SAFETY, 'pre-restore')],
    pendingRestore: null,
    lastRestore: null,
    restoreHistory: [
      {
        status: 'applied',
        backupName: MANUAL,
        safetyBackup: SAFETY,
        schemaVersion: 30,
        sha256: 'a'.repeat(64),
        at: NOW - 3_600_000,
      },
    ],
    migrationBackups: {
      count: 1,
      totalBytes: 1_500_000,
      latest: {
        name: 'agent.db.pre-v2-1700000000000-legacy.sqlite',
        sizeBytes: 1_500_000,
        modifiedAt: NOW - 86_400_000,
        hasConfig: true,
        hasPlugins: false,
      },
      items: [
        {
          name: 'agent.db.pre-v2-1700000000000-legacy.sqlite',
          sizeBytes: 1_500_000,
          modifiedAt: NOW - 86_400_000,
          hasConfig: true,
          hasPlugins: false,
        },
      ],
    },
    backupPolicy: { autoKeep: 7, manualKeep: 10, safetyKeep: 5 },
    database: {
      sizeBytes: 2_200_000,
      walBytes: 32_768,
      pageSize: 4096,
      pageCount: 538,
      freelistCount: 4,
      reclaimableBytes: 16_384,
      tables: [
        { name: 'messages', bytes: 1_200_000 },
        { name: 'sessions', bytes: 600_000 },
      ],
    },
    storage: {
      dataDir: 'D:/maharness/data',
      totalBytes: 8_600_000,
      categories: [
        { key: 'database', bytes: 2_200_000, files: 3 },
        { key: 'backups', bytes: 5_800_000, files: 3 },
        { key: 'tenant-backups', bytes: 0, files: 0 },
        { key: 'migration-backups', bytes: 1_500_000, files: 2 },
        { key: 'other', bytes: 600_000, files: 5 },
      ],
      topEntries: [{ name: 'backups', bytes: 5_800_000, files: 3, directory: true }],
      disk: {
        status: 'ok',
        totalBytes: 512 * 1024 * 1024 * 1024,
        freeBytes: 256 * 1024 * 1024 * 1024,
        freePercent: 50,
        thresholds: { warningFreePercent: 15, criticalFreePercent: 5 },
      },
    },
  };
}

function verifyResult(name: string): MaintenanceBackupVerify {
  return {
    ok: true,
    name,
    kind: 'manual',
    sizeBytes: 2_000_000,
    modifiedAt: NOW - 60_000,
    schemaVersion: 30,
    issues: [],
    checksum: 'b'.repeat(64),
    tables: 12,
    sessions: 4,
    messages: 18,
  };
}

const api = vi.mocked(backupApi);

function rowOf(name: string): HTMLElement {
  const row = screen.getAllByTestId('backup-row').find((element) => element.textContent?.includes(name));
  if (!row) throw new Error(`未找到备份行：${name}`);
  return row;
}

describe('备份恢复中心界面', () => {
  let current: MaintenanceDbStatus;

  beforeEach(() => {
    vi.clearAllMocks();
    current = makeStatus();
    api.status.mockImplementation(async () => structuredClone(current));
    api.create.mockImplementation(async () => {
      const created = backup('agent-2026-12-27T08-00-00-000-manual.db', 'manual', 2_100_000);
      current.backups = [created, ...current.backups];
      return { ok: true, name: created.name, backup: created };
    });
    api.verify.mockImplementation(async (name) => verifyResult(name));
    api.remove.mockImplementation(async (name) => {
      current.backups = current.backups.filter((item) => item.name !== name);
      return { ok: true, name };
    });
    api.stageRestore.mockImplementation(async (name) => {
      const pendingRestore = {
        backupName: name,
        requestedAt: NOW,
        safetyBackup: 'agent-2026-12-27T08-05-00-000-pre-restore.db',
        sha256: 'c'.repeat(64),
        schemaVersion: 30,
      };
      current.pendingRestore = pendingRestore;
      const target = current.backups.find((item) => item.name === name) ?? current.backups[0];
      return { ok: true, pendingRestore, backup: target as MaintenanceBackup };
    });
    api.cancelRestore.mockImplementation(async () => {
      current.pendingRestore = null;
      return { ok: true, canceled: true };
    });
    api.download.mockResolvedValue({ blob: new Blob(['sqlite-backup']), filename: MANUAL });
    URL.createObjectURL = vi.fn(() => 'blob:backup');
    URL.revokeObjectURL = vi.fn();
    HTMLAnchorElement.prototype.click = vi.fn();
  });

  it('加载后渲染健康总览、备份清单、存储占用与历史', async () => {
    render(<BackupCenterSection />);
    expect(await screen.findByTestId('backup-health-card')).toBeTruthy();
    expect(screen.getByRole('heading', { name: '备份与恢复', level: 1 })).toBeTruthy();
    expect(screen.getByText(/保留策略：启动自动备份 7 份 · 人工备份 10 份 · 恢复前安全快照 5 份。/)).toBeTruthy();
    expect(screen.getAllByTestId('backup-row')).toHaveLength(3);
    expect(screen.getByText('agent.db.pre-v2-1700000000000-legacy.sqlite')).toBeTruthy();
    expect(screen.getByText('恢复执行历史')).toBeTruthy();
    expect(screen.getByText(/已用 50\.0% · 剩余/)).toBeTruthy();
  });

  it('支持校验、筛选、搜索与下载备份', async () => {
    render(<BackupCenterSection />);
    await screen.findByTestId('backup-health-card');
    const manualRow = rowOf(MANUAL);
    fireEvent.click(within(manualRow).getByRole('button', { name: '校验' }));
    await waitFor(() => expect(api.verify).toHaveBeenCalledWith(MANUAL));
    expect(await within(rowOf(MANUAL)).findByText(/校验通过 · schema v30 · 会话 4 · 消息 18 · 表 12/)).toBeTruthy();

    fireEvent.click(within(rowOf(MANUAL)).getByRole('button', { name: '下载' }));
    await waitFor(() => expect(api.download).toHaveBeenCalledWith(MANUAL));
    await waitFor(() => expect(URL.createObjectURL).toHaveBeenCalled());

    fireEvent.click(screen.getByRole('button', { name: /人工/ }));
    expect(screen.getAllByTestId('backup-row')).toHaveLength(1);
    fireEvent.click(screen.getByRole('button', { name: /全部/ }));
    fireEvent.change(screen.getByLabelText('筛选备份文件名'), { target: { value: 'auto' } });
    expect(screen.getAllByTestId('backup-row')).toHaveLength(1);
    fireEvent.change(screen.getByLabelText('筛选备份文件名'), { target: { value: 'no-such-file' } });
    expect(screen.getByText('没有符合当前筛选的备份。')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '清除筛选' }));
    expect(screen.getAllByTestId('backup-row')).toHaveLength(3);
  });

  it('暂存恢复需确认；待生效时禁用目标删除与恢复，并可取消', async () => {
    render(<BackupCenterSection />);
    await screen.findByTestId('backup-health-card');
    fireEvent.click(within(rowOf(MANUAL)).getByRole('button', { name: '恢复…' }));
    const dialog = screen.getByRole('alertdialog');
    expect(dialog.textContent).toContain('暂存恢复数据库备份？');
    expect(dialog.textContent).toContain('下次启动应用后才会再次校验并原子替换主库');
    fireEvent.click(within(dialog).getByRole('button', { name: '暂存恢复' }));
    await waitFor(() => expect(api.stageRestore).toHaveBeenCalledWith(MANUAL));

    const banner = await screen.findByTestId('pending-restore-banner');
    expect(banner.textContent).toContain('已暂存恢复计划，重启应用后生效');
    expect(banner.textContent).toContain(MANUAL);
    expect(within(rowOf(MANUAL)).getByText('待恢复目标')).toBeTruthy();
    expect((within(rowOf(MANUAL)).getByRole('button', { name: '恢复…' }) as HTMLButtonElement).disabled).toBe(true);
    expect((within(rowOf(MANUAL)).getByRole('button', { name: '删除…' }) as HTMLButtonElement).disabled).toBe(true);

    fireEvent.click(screen.getByRole('button', { name: '取消待生效恢复' }));
    await waitFor(() => expect(api.cancelRestore).toHaveBeenCalled());
    await waitFor(() => expect(screen.queryByTestId('pending-restore-banner')).toBeNull());
  });

  it('删除需二次确认，仅剩一份备份时禁用删除', async () => {
    render(<BackupCenterSection />);
    await screen.findByTestId('backup-health-card');
    fireEvent.click(within(rowOf(AUTO)).getByRole('button', { name: '删除…' }));
    const dialog = screen.getByRole('alertdialog');
    expect(dialog.textContent).toContain('删除这份数据库备份？');
    fireEvent.click(within(dialog).getByRole('button', { name: '确认删除' }));
    await waitFor(() => expect(api.remove).toHaveBeenCalledWith(AUTO));
    await waitFor(() => expect(screen.getAllByTestId('backup-row')).toHaveLength(2));

    current = { ...makeStatus(), backups: [backup(MANUAL, 'manual')] };
    fireEvent.click(screen.getByRole('button', { name: '刷新状态' }));
    await waitFor(() => expect(screen.getAllByTestId('backup-row')).toHaveLength(1));
    expect((within(rowOf(MANUAL)).getByRole('button', { name: '删除…' }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('立即备份期间锁定全部动作，完成后刷新；失败给出可见错误并可关闭', async () => {
    let resolveCreate: ((value: Awaited<ReturnType<typeof backupApi.create>>) => void) | undefined;
    api.create.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveCreate = resolve;
        }),
    );
    render(<BackupCenterSection />);
    await screen.findByTestId('backup-health-card');
    fireEvent.click(screen.getByRole('button', { name: '立即备份' }));
    await waitFor(() => expect((screen.getByRole('button', { name: '备份中…' }) as HTMLButtonElement).disabled).toBe(true));
    expect((within(rowOf(MANUAL)).getByRole('button', { name: '校验' }) as HTMLButtonElement).disabled).toBe(true);
    const created = backup('agent-2026-12-27T08-00-00-000-manual.db', 'manual', 2_100_000);
    current.backups = [created, ...current.backups];
    resolveCreate?.({ ok: true, name: created.name, backup: created });
    await waitFor(() => expect(screen.getAllByTestId('backup-row')).toHaveLength(4));
    expect((screen.getByRole('button', { name: '立即备份' }) as HTMLButtonElement).disabled).toBe(false);

    api.create.mockRejectedValueOnce(new Error('磁盘空间不足'));
    fireEvent.click(screen.getByRole('button', { name: '立即备份' }));
    expect(await screen.findByText(/操作失败：磁盘空间不足/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '关闭' }));
    await waitFor(() => expect(screen.queryByText(/操作失败：磁盘空间不足/)).toBeNull());
  });
});
