// server/tenant-backup-scheduler.ts —— 应用内本地定时工作区备份计划、保留策略与执行历史。
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { backupTenantWorkspace } from './tenant-backup';
import { writeEncryptedTenantArchive } from './tenant-backup-archive';

export interface TenantBackupPlanRun {
  at: number;
  status: 'ok' | 'error';
  archive?: string;
  error?: string;
  pruned?: number;
}

export interface TenantBackupPlan {
  id: string;
  tenantId: string;
  intervalMinutes: number;
  keep: number;
  enabled: boolean;
  createdAt: number;
  updatedAt: number;
  nextRunAt: number;
  lastRunAt?: number;
  lastStatus?: 'ok' | 'error';
  lastArchive?: string;
  lastError?: string;
  history: TenantBackupPlanRun[];
}

export interface TenantBackupPlanInput {
  id?: string;
  tenantId: string;
  intervalMinutes: number;
  keep: number;
  enabled?: boolean;
}

const PLAN_FILE = 'tenant-backup-plans.json';
const HISTORY_LIMIT = 20;

function safeId(id: string): string {
  return String(id ?? '').replace(/[^A-Za-z0-9_-]/g, '_') || 'default';
}

export function readTenantBackupPlans(dataDir: string): TenantBackupPlan[] {
  const file = join(dataDir, PLAN_FILE);
  if (!existsSync(file)) return [];
  try {
    const parsed = JSON.parse(readFileSync(file, 'utf8')) as { plans?: TenantBackupPlan[] };
    return Array.isArray(parsed.plans) ? parsed.plans : [];
  } catch {
    return [];
  }
}

function writePlans(dataDir: string, plans: TenantBackupPlan[]): void {
  mkdirSync(dataDir, { recursive: true });
  writeFileSync(join(dataDir, PLAN_FILE), JSON.stringify({ version: 1, plans }, null, 2), 'utf8');
}

function validatePlanInput(input: TenantBackupPlanInput): void {
  if (!String(input.tenantId ?? '').trim()) throw Object.assign(new Error('tenantId 不能为空'), { code: 'INVALID_PLAN' });
  if (!Number.isInteger(input.intervalMinutes) || input.intervalMinutes < 5 || input.intervalMinutes > 10080) {
    throw Object.assign(new Error('intervalMinutes 必须是 5–10080 的整数'), { code: 'INVALID_PLAN' });
  }
  if (!Number.isInteger(input.keep) || input.keep < 1 || input.keep > 30) {
    throw Object.assign(new Error('keep 必须是 1–30 的整数'), { code: 'INVALID_PLAN' });
  }
}

export function upsertTenantBackupPlan(dataDir: string, input: TenantBackupPlanInput, now = Date.now()): TenantBackupPlan {
  validatePlanInput(input);
  const plans = readTenantBackupPlans(dataDir);
  const existing = input.id ? plans.find((plan) => plan.id === input.id) : plans.find((plan) => plan.tenantId === input.tenantId);
  const base: TenantBackupPlan = existing ?? {
    id: `plan-${randomId()}`,
    tenantId: input.tenantId.trim(),
    intervalMinutes: input.intervalMinutes,
    keep: input.keep,
    enabled: true,
    createdAt: now,
    updatedAt: now,
    nextRunAt: now,
    history: [],
  };
  const updated: TenantBackupPlan = {
    ...base,
    tenantId: input.tenantId.trim(),
    intervalMinutes: input.intervalMinutes,
    keep: input.keep,
    enabled: input.enabled ?? base.enabled,
    updatedAt: now,
  };
  if (!existing) plans.push(updated);
  else plans[plans.findIndex((plan) => plan.id === existing.id)] = updated;
  writePlans(dataDir, plans);
  return updated;
}

function randomId(): string {
  return `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
}

export function deleteTenantBackupPlan(dataDir: string, id: string): boolean {
  const plans = readTenantBackupPlans(dataDir);
  const next = plans.filter((plan) => plan.id !== id);
  if (next.length === plans.length) return false;
  writePlans(dataDir, next);
  return true;
}

/** 执行一次计划备份：快照 → 主密钥加密归档 → 清理临时快照 → 按 keep 保留。 */
export function runScheduledTenantBackup(opts: { base: string; dataDir: string; plan: TenantBackupPlan; key?: Buffer; now?: number }): {
  archive: string;
  pruned: number;
  bytes: number;
  files: number;
} {
  const now = opts.now ?? Date.now();
  if (!opts.key) throw Object.assign(new Error('未配置本机主密钥，无法加密定时备份'), { code: 'MASTER_KEY_UNAVAILABLE' });
  const snap = backupTenantWorkspace({ base: opts.base, dataDir: opts.dataDir, tenantId: opts.plan.tenantId, now });
  try {
    const info = writeEncryptedTenantArchive({
      backupDir: snap.dir,
      dataDir: opts.dataDir,
      tenantId: opts.plan.tenantId,
      secret: { key: opts.key },
      now,
    });
    const pruned = pruneTenantArchives(opts.dataDir, opts.plan.tenantId, opts.plan.keep);
    return { archive: info.file, pruned, bytes: info.bytes, files: info.entryCount };
  } finally {
    rmSync(snap.dir, { recursive: true, force: true });
  }
}

export function pruneTenantArchives(dataDir: string, tenantId: string, keep: number): number {
  const dir = join(dataDir, 'tenant-archives', safeId(tenantId));
  if (!existsSync(dir)) return 0;
  const files = readdirSync(dir, { withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith('.mhb'))
    .map((entry) => entry.name)
    .sort((a, b) => b.localeCompare(a));
  let pruned = 0;
  for (const name of files.slice(Math.max(1, keep))) {
    try {
      rmSync(join(dir, name), { force: true });
      pruned++;
    } catch {
      /* 单个归档被占用时保留，不打断其余清理 */
    }
  }
  return pruned;
}

export function listTenantArchives(dataDir: string, tenantId: string): { name: string; file: string; bytes: number; mtimeMs: number }[] {
  const dir = join(dataDir, 'tenant-archives', safeId(tenantId));
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith('.mhb'))
    .map((entry) => {
      const file = join(dir, entry.name);
      const st = statSync(file);
      return { name: entry.name, file, bytes: st.size, mtimeMs: st.mtimeMs };
    })
    .sort((a, b) => b.mtimeMs - a.mtimeMs);
}

export class TenantBackupScheduler {
  private timer?: NodeJS.Timeout;
  private ticking?: Promise<void>;
  private stopped = false;

  constructor(
    private readonly opts: {
      base: string;
      dataDir: string;
      key: () => Buffer | undefined;
      pollMs?: number;
      now?: () => number;
    },
  ) {}

  startPolling(): void {
    if (this.timer) return;
    this.timer = setInterval(() => void this.tick(), this.opts.pollMs ?? 30_000);
    this.timer.unref?.();
  }

  shutdown(): void {
    this.stopped = true;
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
  }

  tick(now = this.opts.now?.() ?? Date.now()): Promise<void> {
    if (this.stopped) return Promise.resolve();
    if (this.ticking) return this.ticking;
    this.ticking = this.runDue(now).finally(() => {
      this.ticking = undefined;
    });
    return this.ticking;
  }

  private async runDue(now: number): Promise<void> {
    const plans = readTenantBackupPlans(this.opts.dataDir);
    let changed = false;
    for (let index = 0; index < plans.length; index++) {
      const plan = plans[index];
      if (!plan.enabled || plan.nextRunAt > now) continue;
      try {
        const result = runScheduledTenantBackup({ base: this.opts.base, dataDir: this.opts.dataDir, plan, key: this.opts.key(), now });
        plans[index] = {
          ...plan,
          lastRunAt: now,
          lastStatus: 'ok',
          lastArchive: result.archive,
          lastError: undefined,
          nextRunAt: now + plan.intervalMinutes * 60_000,
          history: [...plan.history, { at: now, status: 'ok' as const, archive: result.archive, pruned: result.pruned }].slice(
            -HISTORY_LIMIT,
          ),
        };
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        plans[index] = {
          ...plan,
          lastRunAt: now,
          lastStatus: 'error',
          lastError: message,
          nextRunAt: now + plan.intervalMinutes * 60_000,
          history: [...plan.history, { at: now, status: 'error' as const, error: message }].slice(-HISTORY_LIMIT),
        };
      }
      changed = true;
    }
    if (changed) writePlans(this.opts.dataDir, plans);
  }
}
