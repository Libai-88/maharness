/**
 * server/routes/approvals.ts —— 审批（执行器级安全机制）
 *
 * 两条路径对称化（曾经的不对称是个真实的违和来源）：
 *   POST /api/approvals/:id  批准 / 拒绝
 *   GET  /api/approvals      挂起清单（含所属会话、"等了多久"、"何时自动作废"）
 * 主执行器的审批走会话 SSE，子代理/并行的审批走全局事件总线——两条都注册在同一块
 * 共享 ApprovalBoard 上，所以这里一份清单就能覆盖全部来源；前端首屏与刷新后据此
 * 把审批卡放回正确的聊天窗口，而不是"卡没了、服务端还在等，10 分钟后说你拒绝了它"。
 *
 * A6-1 收口（可代用户批准）：
 *  1) 变更类端点整体受 `x-maharness-token` 门管辖（server/index.ts 的 createApiTokenGuard，
 *     设了 MAHARNESS_API_TOKEN 就生效）——这是这道门真正的关闭方式。
 *  2) 本文件另加「一次性审批凭据」（approvalToken）：挂起清单被读取时，服务端为每条
 *     挂起审批铸一个随机凭据；POST 必须回带它，用过即作废（一次性的），重放一律 403。
 *     语义是「只有真的看见了这张审批卡的人，才能回答它」，把「盲猜/枚举 id 直接 POST」
 *     和「同一凭据重复使用」两条路收掉。
 *  **威胁模型边界（诚实版，别把它当鉴权）**：凭据经 GET /api/approvals 与 SSE 下发给页面，
 *  同用户的本机进程也能取得它。因此 (2) 抬高盲猜与重放门槛，不能替代 (1) 的进程外授权。
 *  默认行为：local/trusted/remote 都要求一次性凭据；local 可用 MAHARNESS_APPROVAL_TOKEN=0
 *  显式关闭，trusted/remote 不允许关闭。前端三条审批通道都已自动回带凭据。
 */
import type { Express, Request } from 'express';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { getChatRuntime, getRunner, tenantIdOf, type RouteDeps } from './shared';
import { auditAuthorizationDenial, auditAuthorizationGrant, decideCredentialAuthorization } from '../security-policy';

/** 一次性审批凭据的请求头名（也可以放 body 的 approvalToken 字段） */
export const APPROVAL_TOKEN_HEADER = 'x-maharness-approval-token';

/** 是否强制要求凭据：默认强制；只有 local 可用显式 0 关闭兼容 */
export function approvalTokenRequired(): boolean {
  const mode = (process.env.MAHARNESS_MODE ?? 'local').trim().toLowerCase();
  if (mode === 'trusted' || mode === 'remote') return true;
  return process.env.MAHARNESS_APPROVAL_TOKEN?.trim() !== '0';
}

interface IssuedToken {
  token: string;
  /** 铸出时的所属会话：凭据与「同一次挂起」绑定，会话不同视为不匹配 */
  sessionId?: string;
  createdAt: number;
  /** 与审批同生命周期（超时后不再接受） */
  expiresAt: number;
  /** 已使用（一次性）：保留一条墓碑记录，让重放得到明确 403 而不是「没带凭据」 */
  used: boolean;
}

/**
 * 审批凭据登记处（内存态，进程内单例）。
 * 不落库：审批本身就是 10 分钟内存挂起的东西，跨重启无意义（重启后审批已经没了）。
 */
export class ApprovalTokenRegistry {
  private map = new Map<string, IssuedToken>();

  /** 取（或铸）某条挂起审批的凭据；同一 id 重复列举返回同一枚，便于前端刷新 */
  issue(approvalId: string, sessionId: string | undefined, expiresAt: number): string {
    const now = Date.now();
    const cur = this.map.get(approvalId);
    if (cur && !cur.used && cur.expiresAt > now) return cur.token;
    const token = randomBytes(16).toString('hex');
    this.map.set(approvalId, { token, sessionId, createdAt: now, expiresAt, used: false });
    return token;
  }

  /**
   * 校验并消费凭据。返回三种结果，路由据此给不同状态码：
   *   ok      凭据匹配且未使用 → 当场作废（一次性）
   *   expired 凭据所属挂起已超时 → 让调用方继续走「已过期」分支
   *   invalid 凭据错误/已使用（重放）/会话不匹配
   */
  verify(approvalId: string, provided: string): 'ok' | 'invalid' | 'expired' {
    const rec = this.map.get(approvalId);
    if (!rec) return 'invalid'; // 没列举过就直接 POST：无凭据可依
    if (rec.used) return 'invalid'; // 重放
    if (rec.expiresAt <= Date.now()) return 'expired';
    const a = Buffer.from(provided, 'utf8');
    const b = Buffer.from(rec.token, 'utf8');
    if (a.length !== b.length || !timingSafeEqual(a, b)) return 'invalid';
    rec.used = true;
    return 'ok';
  }

  /** 挂起集合变化后剪枝（防内存随会话数缓增：审批本身超时，墓碑也一并清） */
  prune(liveIds: Set<string>): void {
    const now = Date.now();
    for (const [id, rec] of this.map) {
      if (!liveIds.has(id) || rec.expiresAt <= now) this.map.delete(id);
    }
  }

  size(): number {
    return this.map.size;
  }
}

/** 进程级单例（与全局 ApprovalBoard 同一量级的生命周期） */
export const approvalTokens = new ApprovalTokenRegistry();

/** 从请求里掏凭据（body 字段优先，其次专用头） */
function providedApprovalToken(req: Request): string {
  const fromBody = (req.body as { approvalToken?: unknown } | undefined)?.approvalToken;
  if (typeof fromBody === 'string' && fromBody.trim()) return fromBody.trim();
  const h = req.headers[APPROVAL_TOKEN_HEADER];
  const one = Array.isArray(h) ? h[0] : h;
  return typeof one === 'string' ? one.trim() : '';
}

let warnedLooseMode = false;

export function registerApprovalRoutes(app: Express, deps: RouteDeps): void {
  const { kernel } = deps;

  app.get('/api/approvals', (req, res) => {
    const chat = getChatRuntime(kernel);
    if (!chat) return res.json({ pending: [] });
    const sessionId = typeof req.query.sessionId === 'string' ? req.query.sessionId : undefined;
    const runId = typeof req.query.runId === 'string' ? req.query.runId.trim() : undefined;
    const tenantId = tenantIdOf(req);
    const all = chat.listApprovals();
    approvalTokens.prune(new Set(all.map((approval) => approval.id)));
    const tenantChecks = new Map<string, boolean>();
    const belongsToTenant = (approvalSessionId?: string): boolean => {
      if (!approvalSessionId) return true;
      const cached = tenantChecks.get(approvalSessionId);
      if (cached !== undefined) return cached;
      const allowed = Boolean(deps.store.getSession(approvalSessionId, tenantId));
      tenantChecks.set(approvalSessionId, allowed);
      return allowed;
    };
    const pending = all
      .filter(
        (approval) =>
          (!sessionId || approval.sessionId === sessionId) && belongsToTenant(approval.sessionId) && (!runId || approval.runId === runId),
      )
      .map((a) => ({
        ...a,
        // A6-1：本次挂起的回答凭据（一次性）。前端接线 = 存下它并在 POST 里回带。
        approvalToken: approvalTokens.issue(a.id, a.sessionId, a.expiresAt),
      }));
    res.json({ pending });
  });

  app.get('/api/approvals/history', (req, res) => {
    const sessionId = typeof req.query.sessionId === 'string' ? req.query.sessionId : undefined;
    if (sessionId && !deps.store.getSession(sessionId, tenantIdOf(req))) {
      return res.status(404).json({ error: '会话不存在' });
    }
    res.json(deps.store.listApprovalRequests(tenantIdOf(req), sessionId));
  });

  app.post('/api/approvals/:id', (req, res) => {
    const approved = req.body?.approved === true;
    const id = req.params.id;
    const tenantId = tenantIdOf(req);
    const target = getChatRuntime(kernel)
      ?.listApprovals()
      .find((approval) => approval.id === id);
    if (target?.sessionId && !deps.store.getSession(target.sessionId, tenantId)) {
      return res.status(404).json({ error: '这个请求已经过期了' });
    }
    const provided = providedApprovalToken(req);
    const verdict = provided ? approvalTokens.verify(id, provided) : undefined;
    const decision = decideCredentialAuthorization({
      enabled: approvalTokenRequired(),
      supplied: !!provided,
      // 只有明确通过校验的凭据才有效；过期凭据必须和错值/重放一样拒绝。
      valid: verdict === 'ok',
    });
    if (!decision.allowed) {
      if (decision.reason === 'invalid') {
        auditAuthorizationDenial(
          kernel,
          {
            subject: 'anonymous',
            capability: 'approval:respond',
            object: '/api/approvals/:id',
            reason: 'approval-token-invalid',
          },
          deps.store,
        );
        return res.status(403).json({ error: '审批凭据无效或已使用（一次性凭据不可重放）' });
      }
      auditAuthorizationDenial(
        kernel,
        {
          subject: 'anonymous',
          capability: 'approval:respond',
          object: '/api/approvals/:id',
          reason: 'approval-token-required',
        },
        deps.store,
      );
      return res.status(401).json({
        error:
          `未授权：回答审批必须携带一次性凭据（先 GET /api/approvals 取 approvalToken，` +
          `回带于 ${APPROVAL_TOKEN_HEADER} 头或 body.approvalToken）`,
      });
    }
    if (provided && verdict === 'ok')
      auditAuthorizationGrant(
        kernel,
        {
          subject: 'approval-token',
          capability: 'approval:respond',
          object: '/api/approvals/:id',
        },
        deps.store,
      );
    // 过期凭据已在上面按 invalid 拒绝；这里只处理未设 token 门时的本地兼容告警。
    if (!approvalTokenRequired() && !warnedLooseMode) {
      warnedLooseMode = true;
      console.warn('[approvals] MAHARNESS_APPROVAL_TOKEN=0：本地兼容模式未强制一次性审批凭据；' + '远程或受信部署仍会强制。');
    }
    // 审批走执行循环服务（service:runner）的共享审批板入口——与 chat 服务解耦：
    // 循环被别的插件接管时，审批语义（含子代理/并行的审批）仍由接管者负责兑现。
    const runner = getRunner(kernel);
    if (!runner) return res.status(500).json({ error: '执行循环服务未加载' });
    const ok = runner.approveApproval(id, approved);
    if (!ok) return res.status(404).json({ error: '这个请求已经过期了' });
    // 挂起条目已被回答：凭据墓碑随后由 prune 清掉（这里不立刻删，保留一次性语义）
    res.json({ ok: true, approved });
  });
}
