/**
 * 插件子进程运行时监控与崩溃重启监督（对标 PM2 restart policy / VS Code Extension Host 监控）：
 * - 订阅内核 plugin.process.exit：区分主动停机（intentional）与异常崩溃，主动停机绝不拉起。
 * - 滑动窗口重启预算 + 指数退避定时拉起（timer.unref）+ 超预算熔断并按策略自动禁用 + 审计回调。
 * - 面板快照合并子进程资源占用（RSS/堆/CPU）、工具调用量/错误率与重启/熔断状态。
 * 本模块仅依赖注入接口，不 import core 或 kernel 内部路径，保持 server 分层边界。
 */

export interface PluginRestartPolicy {
  autoRestart: boolean;
  maxRestarts: number;
  windowMs: number;
  backoffMs: number;
  autoDisableOnCrashLoop: boolean;
}

export interface ProcessExitInfo {
  pluginId: string;
  code: number | null;
  signal: string | null;
  at: number;
  intentional: boolean;
}

export interface PluginOpsPorts {
  bus: { on(pattern: string, listener: (event: unknown) => void): () => void; emit?(event: unknown): void };
  plugins: {
    list(): {
      manifest: { id: string; name?: string; version?: string };
      state: string;
      error?: string;
      watched?: boolean;
    }[];
    processMetrics?: () => Record<string, unknown>[];
    reload(id: string, start?: boolean): Promise<unknown>;
    enable(id: string): unknown;
    disable(id: string): unknown;
  };
  trace: {
    query(
      traceId?: string,
      filter?: { type?: string; limit?: number },
    ): { pluginId?: string; type?: string; status?: string; durationMs?: number }[];
  };
  getConfig(key: string, fallback?: unknown): unknown;
  persist(entries: readonly (readonly [string, unknown])[]): boolean;
  audit?(action: string, pluginId: string, detail: string): void;
}

export interface PluginOpsRow {
  pluginId: string;
  name: string;
  version: string;
  state: string;
  error?: string;
  watched: boolean;
  process: {
    pid: number | null;
    alive: boolean;
    rssBytes: number;
    heapUsedBytes: number;
    cpuUserMicros: number;
    cpuSystemMicros: number;
  } | null;
  toolCalls: number;
  toolErrors: number;
  toolErrorRatePct: number;
  avgToolMs: number;
  restartsInWindow: number;
  circuitOpen: boolean;
  nextRetryAt: number | null;
  lastExit: ProcessExitInfo | null;
}

const DEFAULT_POLICY: PluginRestartPolicy = {
  autoRestart: true,
  maxRestarts: 3,
  windowMs: 120_000,
  backoffMs: 2_000,
  autoDisableOnCrashLoop: true,
};

const clampInt = (v: unknown, def: number, min: number, max: number): number => {
  const n = typeof v === 'number' ? v : Number(v);
  return Number.isFinite(n) ? Math.min(max, Math.max(min, Math.round(n))) : def;
};

export function sanitizeRestartPolicy(input: unknown, prev: PluginRestartPolicy = DEFAULT_POLICY): PluginRestartPolicy {
  const raw = (input && typeof input === 'object' ? input : {}) as Partial<PluginRestartPolicy>;
  return {
    autoRestart: typeof raw.autoRestart === 'boolean' ? raw.autoRestart : prev.autoRestart,
    maxRestarts: clampInt(raw.maxRestarts, prev.maxRestarts, 1, 20),
    windowMs: clampInt(raw.windowMs, prev.windowMs, 5_000, 3_600_000),
    backoffMs: clampInt(raw.backoffMs, prev.backoffMs, 200, 60_000),
    autoDisableOnCrashLoop: typeof raw.autoDisableOnCrashLoop === 'boolean' ? raw.autoDisableOnCrashLoop : prev.autoDisableOnCrashLoop,
  };
}

interface PluginOpsState {
  policy: PluginRestartPolicy;
  restarts: Map<string, number[]>;
  timers: Map<string, ReturnType<typeof setTimeout>>;
  nextRetryAt: Map<string, number>;
  circuitOpen: Set<string>;
  lastExit: Map<string, ProcessExitInfo>;
}

function toProcessUsage(row: Record<string, unknown>): NonNullable<PluginOpsRow['process']> | null {
  const usage = (row.usage ?? row) as Record<string, unknown>;
  const num = (a: string, b: string) => {
    const va = usage[a],
      vb = usage[b];
    return typeof va === 'number' ? va : typeof vb === 'number' ? vb : 0;
  };
  const pid = typeof row.pid === 'number' ? row.pid : null;
  return {
    pid,
    alive: Boolean(row.alive),
    rssBytes: num('rss', 'rssBytes'),
    heapUsedBytes: num('heapUsed', 'heapUsedBytes'),
    cpuUserMicros: num('cpuUser', 'cpuUserMicros'),
    cpuSystemMicros: num('cpuSystem', 'cpuSystemMicros'),
  };
}

function toolStatsByPlugin(steps: readonly { pluginId?: string; type?: string; status?: string; durationMs?: number }[]) {
  const map = new Map<string, { calls: number; errors: number; totalMs: number }>();
  for (const s of steps) {
    if (s.type !== 'tool_call' || !s.pluginId || s.status === 'running') continue;
    const cur = map.get(s.pluginId) ?? { calls: 0, errors: 0, totalMs: 0 };
    cur.calls++;
    if (s.status === 'error') cur.errors++;
    cur.totalMs += s.durationMs ?? 0;
    map.set(s.pluginId, cur);
  }
  return map;
}

export class PluginOpsSupervisor {
  private readonly state: PluginOpsState;
  private readonly offBus: () => void;
  private disposed = false;

  constructor(private readonly ports: PluginOpsPorts) {
    this.state = {
      policy: sanitizeRestartPolicy(ports.getConfig('plugins.restartPolicy')),
      restarts: new Map(),
      timers: new Map(),
      nextRetryAt: new Map(),
      circuitOpen: new Set(),
      lastExit: new Map(),
    };
    this.offBus = ports.bus.on('plugin.process.exit', (event) => {
      const data = (event as { data?: ProcessExitInfo })?.data;
      if (data?.pluginId) this.handleExit(data);
    });
  }

  getPolicy(): PluginRestartPolicy {
    return { ...this.state.policy };
  }

  updatePolicy(input: unknown): PluginRestartPolicy {
    this.state.policy = sanitizeRestartPolicy(input, this.state.policy);
    this.ports.persist([['plugins.restartPolicy', this.state.policy]]);
    if (!this.state.policy.autoRestart) this.clearTimers();
    return this.getPolicy();
  }

  private clearTimers(): void {
    for (const timer of this.state.timers.values()) clearTimeout(timer);
    this.state.timers.clear();
    this.state.nextRetryAt.clear();
  }

  private pruneRestarts(pluginId: string, now = Date.now()): number[] {
    const list = (this.state.restarts.get(pluginId) ?? []).filter((t) => now - t < this.state.policy.windowMs);
    this.state.restarts.set(pluginId, list);
    return list;
  }

  handleExit(info: ProcessExitInfo): void {
    this.state.lastExit.set(info.pluginId, info);
    const prevTimer = this.state.timers.get(info.pluginId);
    if (prevTimer) clearTimeout(prevTimer);
    this.state.timers.delete(info.pluginId);
    this.state.nextRetryAt.delete(info.pluginId);
    if (info.intentional || !this.state.policy.autoRestart || this.disposed || this.state.circuitOpen.has(info.pluginId)) return;
    const recent = this.pruneRestarts(info.pluginId);
    if (recent.length >= this.state.policy.maxRestarts) {
      this.openCircuit(info.pluginId);
      return;
    }
    const delay = Math.min(60_000, this.state.policy.backoffMs * 2 ** recent.length);
    recent.push(Date.now());
    this.scheduleRestart(info.pluginId, delay);
  }

  private openCircuit(pluginId: string): void {
    this.state.circuitOpen.add(pluginId);
    this.state.nextRetryAt.delete(pluginId);
    let disabled = false;
    if (this.state.policy.autoDisableOnCrashLoop) {
      try {
        this.ports.plugins.disable(pluginId);
        disabled = true;
      } catch {
        disabled = false;
      }
    }
    this.ports.audit?.(
      'plugin.crash_circuit_open',
      pluginId,
      `窗口内重启超过 ${this.state.policy.maxRestarts} 次触发熔断${disabled ? '并自动禁用插件' : ''}`,
    );
  }

  private scheduleRestart(pluginId: string, delayMs: number): void {
    this.state.nextRetryAt.set(pluginId, Date.now() + delayMs);
    const timer = setTimeout(() => {
      this.state.timers.delete(pluginId);
      this.state.nextRetryAt.delete(pluginId);
      if (this.disposed) return;
      this.ports.plugins
        .reload(pluginId, true)
        .then(() => this.ports.audit?.('plugin.auto_restart', pluginId, `退避 ${delayMs}ms 后自动拉起成功`))
        .catch((err) => this.ports.audit?.('plugin.auto_restart_failed', pluginId, err instanceof Error ? err.message : String(err)));
    }, delayMs);
    timer.unref?.();
    this.state.timers.set(pluginId, timer);
  }

  async restartNow(pluginId: string): Promise<void> {
    const timer = this.state.timers.get(pluginId);
    if (timer) clearTimeout(timer);
    this.state.timers.delete(pluginId);
    this.state.nextRetryAt.delete(pluginId);
    this.state.circuitOpen.delete(pluginId);
    this.state.restarts.delete(pluginId);
    await this.ports.plugins.reload(pluginId, true);
    this.ports.audit?.('plugin.manual_restart', pluginId, '管理员手动重启子进程插件并复位熔断');
  }

  async resume(pluginId: string): Promise<void> {
    this.ports.plugins.enable(pluginId);
    await this.restartNow(pluginId);
    this.ports.audit?.('plugin.ops_resume', pluginId, '恢复被熔断/禁用的插件并重新加载');
  }

  snapshot(): { policy: PluginRestartPolicy; plugins: PluginOpsRow[] } {
    const procMap = new Map<string, Record<string, unknown>>();
    for (const row of this.ports.plugins.processMetrics?.() ?? []) {
      if (typeof row.pluginId === 'string') procMap.set(row.pluginId, row);
    }
    const toolStats = toolStatsByPlugin(this.ports.trace.query(undefined, { type: 'tool_call', limit: 3000 }));
    const now = Date.now();
    const plugins = this.ports.plugins.list().map((item) => {
      const id = item.manifest.id;
      const st = toolStats.get(id);
      return {
        pluginId: id,
        name: item.manifest.name ?? id,
        version: item.manifest.version ?? '',
        state: item.state,
        error: item.error,
        watched: Boolean(item.watched),
        process: procMap.has(id) ? toProcessUsage(procMap.get(id)!) : null,
        toolCalls: st?.calls ?? 0,
        toolErrors: st?.errors ?? 0,
        toolErrorRatePct: st?.calls ? Math.round((st.errors / st.calls) * 1000) / 10 : 0,
        avgToolMs: st?.calls ? Math.round(st.totalMs / st.calls) : 0,
        restartsInWindow: this.pruneRestarts(id, now).length,
        circuitOpen: this.state.circuitOpen.has(id),
        nextRetryAt: this.state.nextRetryAt.get(id) ?? null,
        lastExit: this.state.lastExit.get(id) ?? null,
      };
    });
    return { policy: this.getPolicy(), plugins };
  }

  dispose(): void {
    this.disposed = true;
    this.clearTimers();
    this.offBus();
  }
}
