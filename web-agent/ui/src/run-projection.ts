/** 单个会话在当前界面上的读栅栏；epoch 变化后旧 surface 的所有写入都必须被丢弃。 */
export interface ProjectionSurface {
  readonly sessionId: string;
  readonly epoch: number;
}

export type ProjectionOutcome =
  | 'applied'
  | 'fenced'
  | 'stale_stream'
  | 'stale_cursor'
  | 'handoff'
  | 'runtime_active'
  | 'already_handed_off';

interface RunProjectionState {
  streamId?: string;
  cursor: number;
  activeLeaseId?: number;
  handedOff: boolean;
  persistedTurn: number;
}

export class RuntimeStreamLease {
  private closed = false;

  constructor(
    private readonly store: RunProjectionStore,
    readonly surface: ProjectionSurface,
    readonly runId: string,
    readonly streamId: string,
    private readonly leaseId: number,
    private readonly state: RunProjectionState,
  ) {}

  get cursor(): number {
    return this.state.cursor;
  }

  get active(): boolean {
    return !this.closed && this.state.activeLeaseId === this.leaseId;
  }

  /** 每次写入都携带 (streamId, cursor)：位置不高于已应用值则丢弃；已交接或已过期连接不得再写。 */
  accept(seq: number, apply: () => void): ProjectionOutcome {
    if (!this.store.isCurrent(this.surface)) return 'fenced';
    if (this.state.handedOff) return 'handoff';
    if (!this.active) return 'stale_stream';
    if (!Number.isSafeInteger(seq) || seq <= this.state.cursor) return 'stale_cursor';
    apply();
    this.state.cursor = seq;
    return 'applied';
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    if (this.state.activeLeaseId === this.leaseId) this.state.activeLeaseId = undefined;
  }
}

export class RunProjectionStore {
  private readonly epochs = new Map<string, number>();
  private readonly runs = new Map<string, RunProjectionState>();
  private leaseSeq = 0;

  /** 打开/重新装载一个会话：只递增该会话 epoch，其他会话不受影响。 */
  openSession(sessionId: string): ProjectionSurface {
    const epoch = (this.epochs.get(sessionId) ?? 0) + 1;
    this.epochs.set(sessionId, epoch);
    return { sessionId, epoch };
  }

  isCurrent(surface: ProjectionSurface): boolean {
    return this.epochs.get(surface.sessionId) === surface.epoch;
  }

  /** 仅当 surface 仍是该会话当前栅栏时才失效，避免旧清理误伤新视图。 */
  fence(surface: ProjectionSurface): void {
    if (this.isCurrent(surface)) this.epochs.set(surface.sessionId, surface.epoch + 1);
  }

  /** 开启某个 Run 的运行时流写者；新租约立即让同 run 的旧租约过期（单写者）。 */
  beginStream(surface: ProjectionSurface, runId: string, streamId: string, after = 0): RuntimeStreamLease {
    const state = this.runState(runId);
    state.streamId = streamId;
    state.cursor = Math.max(state.cursor, Number.isSafeInteger(after) ? after : 0);
    const leaseId = ++this.leaseSeq;
    state.activeLeaseId = leaseId;
    return new RuntimeStreamLease(this, surface, runId, streamId, leaseId, state);
  }

  /** 持久化完成栅栏：只允许交接一次；运行流租约未关闭时拒绝。 */
  handoff(surface: ProjectionSurface, runId: string, turn: number, apply?: () => void): ProjectionOutcome {
    if (!this.isCurrent(surface)) return 'fenced';
    const state = this.runState(runId);
    if (state.handedOff) return 'already_handed_off';
    if (state.activeLeaseId !== undefined) return 'runtime_active';
    state.handedOff = true;
    state.persistedTurn = Math.max(0, Number.isSafeInteger(turn) ? turn : 0);
    apply?.();
    return 'applied';
  }

  /** 交接后由持久历史接管；位置不高于已应用 turn 的写入丢弃，不与实时投影合并。 */
  applyPersisted(surface: ProjectionSurface, runId: string, turn: number, apply: () => void): ProjectionOutcome {
    if (!this.isCurrent(surface)) return 'fenced';
    const state = this.runState(runId);
    if (!state.handedOff) return 'runtime_active';
    if (!Number.isSafeInteger(turn) || turn <= state.persistedTurn) return 'stale_cursor';
    apply();
    state.persistedTurn = turn;
    return 'applied';
  }

  private runState(runId: string): RunProjectionState {
    let state = this.runs.get(runId);
    if (!state) {
      state = { cursor: 0, handedOff: false, persistedTurn: -1 };
      this.runs.set(runId, state);
    }
    return state;
  }
}

/** 界面共享的默认投影仓库；测试可自行 new RunProjectionStore() 隔离。 */
export const runProjection = new RunProjectionStore();
