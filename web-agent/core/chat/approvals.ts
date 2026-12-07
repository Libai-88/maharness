/**
 * core/chat/approvals.ts —— 审批共享注册表
 * 子代理/并行任务各自创建独立 AgentRunner。若审批注册在 runner 实例私有 Map，
 * 服务端 /api/approvals/:id 只能查到主 runner 的条目——子代理审批静默挂起直到超时。
 * 全部 runner 共享同一 board：审批 ID 为全局唯一 UUID，任意 runner 注册、
 * 任意入口批准——审批可达性不再依赖"审批由哪个 runner 产生"。
 */

/** 审批等待超时（毫秒）：10 分钟未响应自动拒绝 */
export const APPROVAL_TIMEOUT = 10 * 60 * 1000;

export interface ApprovalInfo {
  name: string;
  summary: string;
  args?: unknown;
  /** 审批所属会话：刷新/换会话后前端才知道该把这张卡放回哪段聊天里 */
  sessionId?: string;
  /** 审批所属 run：子代理/并行审批继承父 run，运行检查器与 API 可据此归因 */
  runId?: string;
  /** 直接父 run（顶层 run 的审批缺省） */
  parentRunId?: string;
  /** 审批发起方：进程内子代理 / 并行小队；用来区分共享父 run 的委派审批 */
  approvalSource?: 'subagent' | 'parallel';
}

/** 挂起中的审批（对前端可见的形状：含"等了多久"与"什么时候自动作废"） */
export interface PendingApproval extends ApprovalInfo {
  id: string;
  /** 注册时刻 */
  createdAt: number;
  /** 自动拒绝时刻（到点后服务端会 resolve(false)，前端据此把卡撤掉） */
  expiresAt: number;
}

interface ApprovalRecord {
  resolve: (approved: boolean) => void;
  timer?: NodeJS.Timeout;
  info: ApprovalInfo;
  createdAt: number;
  expiresAt: number;
}

export class ApprovalBoard {
  private map = new Map<string, ApprovalRecord>();
  /** 可选审计钩子：注册/决策/撤回时通知宿主持久化；异常不得影响审批流程 */
  onRegister?: (approval: PendingApproval) => void;
  onResolve?: (id: string, approved: boolean, reason: 'user' | 'timeout' | 'withdrawn') => void;
  onWithdraw?: (id: string) => void;

  constructor(private timeoutMs: number = APPROVAL_TIMEOUT) {}

  /** 注册审批：登记即启动超时计时（到时自动拒绝，resolve(false)） */
  register(id: string, info: ApprovalInfo, resolve: (approved: boolean) => void): void {
    const createdAt = Date.now();
    const expiresAt = createdAt + this.timeoutMs;
    const timer = setTimeout(() => {
      if (this.map.delete(id)) {
        resolve(false);
        try {
          this.onResolve?.(id, false, 'timeout');
        } catch {
          /* 审计失败不影响审批 */
        }
      }
    }, this.timeoutMs);
    timer.unref?.();
    this.map.set(id, { resolve, timer, info, createdAt, expiresAt });
    try {
      this.onRegister?.({ id, ...info, createdAt, expiresAt });
    } catch {
      /* 审计失败不影响审批 */
    }
  }

  /** 批准/拒绝：命中返回 true 并解除挂起（含超时计时器清理）；未知 ID 返回 false */
  approve(id: string, approved: boolean): boolean {
    const rec = this.map.get(id);
    if (!rec) return false;
    this.map.delete(id);
    if (rec.timer) clearTimeout(rec.timer);
    rec.resolve(approved);
    try {
      this.onResolve?.(id, approved, 'user');
    } catch {
      /* 审计失败不影响审批 */
    }
    return true;
  }

  has(id: string): boolean {
    return this.map.has(id);
  }

  /** 撤下挂起审批（不 resolve）：任务被停止时调用——清掉计时器、不留无人应答的条目。
   *  与 approve 的区别正是"没人批准也没人拒绝，这件事已经不存在了"。 */
  withdraw(id: string): void {
    const rec = this.map.get(id);
    if (!rec) return;
    this.map.delete(id);
    if (rec.timer) clearTimeout(rec.timer);
    try {
      this.onWithdraw?.(id);
    } catch {
      /* 审计失败不影响审批 */
    }
  }

  get(id: string): ApprovalInfo | undefined {
    return this.map.get(id)?.info;
  }

  list(): { id: string; info: ApprovalInfo }[] {
    return [...this.map.entries()].map(([id, rec]) => ({ id, info: rec.info }));
  }

  /** 挂起清单（含时限）：GET /api/approvals 与新 SSE 连接的回放快照都用它——
   *  刷新页面后审批卡能原位回来，而不是"卡没了但服务端还在等，10 分钟后说你拒绝了它"。 */
  listPending(sessionId?: string): PendingApproval[] {
    return [...this.map.entries()]
      .filter(([, rec]) => !sessionId || rec.info.sessionId === sessionId)
      .map(([id, rec]) => ({ id, ...rec.info, createdAt: rec.createdAt, expiresAt: rec.expiresAt }));
  }

  get size(): number {
    return this.map.size;
  }

  /** 清空全部挂起审批（拒绝）；测试隔离用独立 board 实例 */
  dispose(): void {
    for (const id of [...this.map.keys()]) this.approve(id, false);
  }
}

/** 进程级共享实例：主 runner 与子 runner 默认共用，服务端审批入口由此对子代理审批可达 */
export const globalApprovalBoard = new ApprovalBoard();
