/** User-authorized scheduled recovery uses the durable task runtime. */
import { existsSync, readFileSync, renameSync } from 'node:fs';
import type { Store } from './db';
import type { RunService } from './run-service';
import type { ScheduleJob } from './schedule-store';

export type { ScheduleJob, ScheduleState } from './schedule-store';

interface ScheduleFile {
  version: 1;
  jobs: ScheduleJob[];
}

interface AutomationTicker {
  tickDue(now: number): void | Promise<void>;
  startPolling(intervalMs: number): void;
  stopPolling(): void;
  waitForPolling?(): Promise<void>;
}

const MAX_JOBS = 200;

function loadLegacyJobs(file?: string): ScheduleJob[] {
  try {
    if (!file || !existsSync(file)) return [];
    const parsed = JSON.parse(readFileSync(file, 'utf8')) as ScheduleFile;
    if (parsed?.version !== 1 || !Array.isArray(parsed.jobs)) return [];
    return parsed.jobs
      .filter((job) => job && typeof job.id === 'string' && typeof job.sessionId === 'string')
      .map((job) => ({
        ...job,
        tenantId: job.tenantId || 'default',
        state: ['pending', 'running', 'done', 'failed'].includes(job.state) ? job.state : 'failed',
      }));
  } catch {
    return [];
  }
}

function archiveLegacyJobs(file?: string): void {
  if (!file || !existsSync(file)) return;
  try {
    renameSync(file, `${file}.migrated`);
  } catch {
    /* The database import is idempotent; a stale source file is harmless. */
  }
}

export class Scheduler {
  private timer?: NodeJS.Timeout;
  private stopped = false;
  private ticking?: Promise<void>;
  private shuttingDown?: Promise<void>;
  private readonly automationTasks = new Set<Promise<void>>();
  private readonly running = new Set<string>();
  private service?: Pick<RunService, 'get' | 'resume'>;
  private automations?: AutomationTicker;

  constructor(
    private readonly store: Store,
    private readonly opts: {
      file: string;
      intervalMs?: number;
      now?: () => number;
    },
  ) {
    const legacy = loadLegacyJobs(opts.file);
    for (const job of legacy) store.schedules.insert(job);
    if (legacy.length) archiveLegacyJobs(opts.file);
    store.schedules.failInterrupted(this.now(), '服务已重启，请核对任务后手动恢复');
  }
  attach(service: Pick<RunService, 'get' | 'resume'>): void {
    this.service = service;
  }
  attachAutomations(service: AutomationTicker): void {
    this.automations = service;
    if (this.timer) service.startPolling(this.intervalMs());
  }

  start(): void {
    if (this.timer || this.stopped) return;
    const interval = this.intervalMs();
    this.timer = setInterval(() => {
      void this.tick().catch(() => undefined);
    }, interval);
    this.timer.unref?.();
    this.automations?.startPolling(interval);
    void this.tick().catch(() => undefined);
  }

  stop(): void {
    this.stopped = true;
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
    this.automations?.stopPolling();
  }

  shutdown(): Promise<void> {
    if (this.shuttingDown) return this.shuttingDown;
    this.stop();
    this.shuttingDown = (async () => {
      // stop 后不会再有新 tick 启动；但已在途的 tick 可能在本次快照之后才注册自动化派发任务，
      // 因此循环排空，避免任何在途 Promise 在 Store 关闭后才触碰数据库。
      for (;;) {
        const tick = this.ticking;
        if (tick) await tick.catch(() => undefined);
        if (this.automationTasks.size === 0) break;
        await Promise.all([...this.automationTasks]);
      }
      const pendingPoll = this.automations?.waitForPolling?.();
      if (pendingPoll) await Promise.resolve(pendingPoll).catch(() => undefined);
    })();
    return this.shuttingDown;
  }

  list(tenantId?: string): ScheduleJob[] {
    return this.store.schedules.list(tenantId);
  }

  schedule(input: {
    sessionId: string;
    tenantId: string;
    dueAt: number;
    runId?: string;
    principalRole?: ScheduleJob['principalRole'];
  }): ScheduleJob {
    const now = this.now();
    const job: ScheduleJob = {
      id: `sch_${now.toString(36)}_${Math.random().toString(36).slice(2, 10)}`,
      sessionId: input.sessionId,
      runId: input.runId,
      principalRole: input.principalRole,
      tenantId: input.tenantId,
      dueAt: Math.max(now, Math.trunc(input.dueAt)),
      state: 'pending',
      attempts: 0,
      createdAt: now,
      updatedAt: now,
    };
    this.store.schedules.insert(job);
    this.prune();
    return job;
  }

  cancel(id: string, tenantId?: string): boolean {
    const job = this.store.schedules.get(id, tenantId);
    if (!job || job.state === 'running' || job.state === 'done') return false;
    job.state = 'failed';
    job.lastError = 'cancelled';
    job.updatedAt = this.now();
    this.store.schedules.update(job);
    return true;
  }

  tick(): Promise<void> {
    if (this.stopped || this.ticking) return this.ticking ?? Promise.resolve();
    const task = Promise.resolve()
      .then(() => this.dispatch())
      .finally(() => {
        this.ticking = undefined;
      });
    this.ticking = task;
    return task;
  }

  private async dispatch(): Promise<void> {
    if (this.stopped) return;
    const now = this.now();
    this.dispatchAutomations(now);
    const due = this.store.schedules.list().filter((job) => job.state === 'pending' && job.dueAt <= now && !this.running.has(job.id));
    await Promise.all(due.map((job) => this.run(job, now)));
  }

  private dispatchAutomations(now: number): void {
    if (!this.automations) return;
    try {
      const result = this.automations.tickDue(now);
      if (result && typeof (result as Promise<void>).catch === 'function') {
        const task = Promise.resolve(result)
          .catch(() => undefined)
          .finally(() => {
            this.automationTasks.delete(task);
          });
        this.automationTasks.add(task);
      }
    } catch {
      /* 自动化派发自身记录错误，不能阻断到期恢复。 */
    }
  }

  private async run(job: ScheduleJob, now: number): Promise<void> {
    if (this.stopped) return;
    const current = this.store.schedules.get(job.id, job.tenantId);
    if (current?.state !== 'pending' || current.dueAt > now) return;
    job = current;
    this.running.add(job.id);
    job.state = 'running';
    job.updatedAt = this.now();
    this.store.schedules.update(job);
    try {
      if (!this.store.getSession(job.sessionId, job.tenantId)) {
        job.state = 'failed';
        job.lastError = '会话不存在或租户不匹配';
        return;
      }
      if (!job.runId) {
        job.state = 'failed';
        job.lastError = '旧 checkpoint 仅供查看，请确认已发生的操作后发起新任务';
        return;
      }
      if (!this.service) throw new Error('任务运行服务不可用');
      const run = this.service.get(job.runId, job.tenantId);
      if (run.sessionId !== job.sessionId || run.parentId) throw new Error('任务不属于该会话或为子任务');
      this.service.resume(run.id, job.tenantId, job.principalRole);
      job.state = 'done';
      job.lastError = undefined;
    } catch (error) {
      // Recovery can start side effects: an ambiguous failure must never be retried automatically.
      job.state = 'failed';
      job.lastError = error instanceof Error ? error.message : String(error);
    } finally {
      job.updatedAt = this.now();
      this.running.delete(job.id);
      this.prune();
      this.store.schedules.update(job);
    }
  }

  private prune(): void {
    this.store.schedules.prune(MAX_JOBS);
  }

  private intervalMs(): number {
    return Math.max(250, this.opts.intervalMs ?? 5_000);
  }

  private now(): number {
    return this.opts.now?.() ?? Date.now();
  }
}
