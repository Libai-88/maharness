/**
 * server/http/api-token.ts —— 变更类端点 token 门与租户解析。
 *
 * 威胁模型边界见 createApiTokenGuard 注释：这是「显式授权」门槛，不是进程隔离边界。
 * 从 server/index.ts 拆出以便入口文件只做启动编排；对外导出仍经 server/index.ts 汇总。
 */
import { timingSafeEqual } from 'node:crypto';
import type express from 'express';
import type { Kernel } from '../../kernel';
import type { Store } from '../db';
import type { DeployConfig } from '../deploy-mode';
import { methodRequiresAuth } from '../deploy-mode';
import {
  auditAuthorizationDenial,
  auditAuthorizationGrant,
  type AuthorizationDenialReason,
  CredentialFailureLimiter,
  decideCredentialAuthorization,
} from '../security-policy';

// ---- A6-b 变更类端点的可选 token 门 ----
/** 校验头名（前端接线时用同一个常量，避免拼写漂移） */
export const MUTATION_TOKEN_HEADER = 'x-maharness-token';
/** 需要显式授权的变更类方法（GET/HEAD 只读端点不受影响） */
const MUTATING_METHODS = new Set(['POST', 'PATCH', 'PUT', 'DELETE']);

const LOCAL_DEFAULT: DeployConfig = { mode: 'local', bindHost: '127.0.0.1', authRequired: false, approvalEnforced: false } as DeployConfig;

type ApiToken = NonNullable<ReturnType<Store['findApiToken']>>;
type AuthedRequest = express.Request & { tenantId?: string; apiRole?: string };
type GuardOutcome = 'next' | 'done';

interface GuardContext {
  config: DeployConfig;
  method: string;
  mutating: boolean;
  capability: string;
  provided: string;
  expected: string;
  readonly: string;
  accepted: string[];
  auditObject: string;
  clientKey: string;
}

function requestApiToken(req: express.Request): string {
  const raw = req.headers[MUTATION_TOKEN_HEADER] ?? req.headers.authorization;
  const one = Array.isArray(raw) ? raw[0] : raw;
  if (typeof one !== 'string') return '';
  const value = one.trim();
  return /^Bearer\s+(.+)$/i.exec(value)?.[1].trim() ?? value;
}

function auditRouteObject(req: express.Request): string {
  const path = typeof req.path === 'string' ? req.path : typeof req.originalUrl === 'string' ? req.originalUrl.split('?', 1)[0] : '';
  const segments = path.split('/');
  return `/api/${segments[2] ?? segments[1] ?? ''}`;
}

/**
 * 当前生效的 API token。
 * **每次请求都读** process.env（不是启动快照）：与本项目「.env 改动即生效」的心智模型一致，
 * 也让运维可以经 .env 热更新开关这道门。空/未设 = 关闭。
 */
export function requiredApiToken(): string {
  return String(process.env.MAHARNESS_API_TOKEN ?? '').trim();
}

/** 只读角色 token：仅允许读请求，并绑定 MAHARNESS_READONLY_TENANT。 */
export function readonlyApiToken(): string {
  return String(process.env.MAHARNESS_READONLY_TOKEN ?? '').trim();
}

/** 只读 token 绑定的租户；未配置时只能访问 default，防止换 header 横穿租户。 */
export function readonlyTenant(): string {
  const raw = String(process.env.MAHARNESS_READONLY_TENANT ?? '').trim();
  return TENANT_ID_RE.test(raw) ? raw : 'default';
}

export const TENANT_HEADER = 'x-maharness-tenant';
const TENANT_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;

export function tenantFromRequest(req: { headers?: Record<string, unknown> }): string {
  const raw = req.headers?.[TENANT_HEADER];
  const value = Array.isArray(raw) ? raw[0] : raw;
  const candidate = typeof value === 'string' ? value.trim() : '';
  if (TENANT_ID_RE.test(candidate)) return candidate;
  const fallback = String(process.env.MAHARNESS_DEFAULT_TENANT ?? '').trim();
  return TENANT_ID_RE.test(fallback) ? fallback : 'default';
}

/** 常量时间比较（长度不等直接 false，避免逐字节早退把 token 长度/前缀做成侧信道） */
function tokenMatches(provided: string, expected: string): boolean {
  if (!provided || !expected) return false;
  const a = Buffer.from(provided, 'utf8');
  const b = Buffer.from(expected, 'utf8');
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

function buildGuardContext(req: express.Request, config: DeployConfig): GuardContext {
  const method = String(req.method ?? '').toUpperCase();
  const provided = requestApiToken(req);
  const expected = requiredApiToken();
  const readonly = readonlyApiToken();
  const forwardedFor = req.headers['x-forwarded-for'];
  const clientKey = req.socket?.remoteAddress ?? req.ip ?? (Array.isArray(forwardedFor) ? forwardedFor[0] : forwardedFor) ?? 'unknown';
  return {
    config,
    method,
    mutating: MUTATING_METHODS.has(method),
    capability: `http:${method.toLowerCase()}`,
    provided,
    expected,
    readonly,
    accepted: (MUTATING_METHODS.has(method) ? [expected] : [expected, readonly]).filter(Boolean),
    auditObject: auditRouteObject(req),
    clientKey,
  };
}

/** 拒绝并记账的统一出口（租户越界 / 凭据无效共用）。 */
function deny(
  ctx: GuardContext,
  res: express.Response,
  kernel: Kernel | undefined,
  store: Store | undefined,
  reason: AuthorizationDenialReason,
  status: number,
  error: string,
): GuardOutcome {
  if (kernel)
    auditAuthorizationDenial(kernel, { subject: 'anonymous', capability: ctx.capability, object: ctx.auditObject, reason }, store);
  res.status(status).json({ error });
  return 'done';
}

/** 解析已登记的租户 token：校验只读角色越权与跨租户访问。 */
function authorizeRegisteredToken(
  ctx: GuardContext,
  req: express.Request,
  res: express.Response,
  kernel: Kernel | undefined,
  store: Store | undefined,
  limiter: CredentialFailureLimiter,
  token: ApiToken,
): GuardOutcome {
  if (ctx.mutating && token.role === 'readonly') {
    return deny(ctx, res, kernel, store, 'tenant-scope-denied', 403, 'Forbidden: 只读 token 不能执行变更请求');
  }
  const rawTenant = req.headers[TENANT_HEADER];
  const headerTenant = Array.isArray(rawTenant) ? rawTenant[0] : rawTenant;
  const requested = typeof headerTenant === 'string' && TENANT_ID_RE.test(headerTenant.trim()) ? headerTenant.trim() : '';
  if (token.role !== 'admin' && requested && requested !== token.tenantId) {
    return deny(ctx, res, kernel, store, 'tenant-scope-denied', 403, 'Forbidden: token 无权访问该租户');
  }
  const authed = req as AuthedRequest;
  authed.tenantId = token.role === 'admin' && requested ? requested : token.tenantId;
  authed.apiRole = token.role;
  limiter.recordSuccess(ctx.clientKey);
  if (kernel) auditAuthorizationGrant(kernel, { subject: 'api-token', capability: ctx.capability, object: ctx.auditObject }, store);
  return 'next';
}

/** 静态 token（MAHARNESS_API_TOKEN / MAHARNESS_READONLY_TOKEN）校验。 */
function authorizeStaticCredential(
  ctx: GuardContext,
  req: express.Request,
  res: express.Response,
  kernel: Kernel | undefined,
  store: Store | undefined,
  limiter: CredentialFailureLimiter,
): GuardOutcome {
  const matched = ctx.accepted.find((candidate) => tokenMatches(ctx.provided, candidate));
  const decision = decideCredentialAuthorization({ enabled: true, supplied: !!ctx.provided, valid: !!matched });
  if (!decision.allowed) {
    if (kernel)
      auditAuthorizationDenial(
        kernel,
        {
          subject: 'anonymous',
          capability: ctx.capability,
          object: req.route?.path ? `${req.baseUrl}${req.route.path}` : ctx.auditObject,
          reason: decision.reason === 'invalid' ? 'api-token-invalid' : 'api-token-required',
        },
        store,
      );
    if (decision.reason === 'invalid') limiter.recordFailure(ctx.clientKey);
    // 不回显期望值、不区分「没带」与「带错」的细节（只说需要哪个头），避免给探测者提示
    res.status(401).json({
      error: `未授权：服务端已启用 MAHARNESS_API_TOKEN，变更类请求必须携带 ${MUTATION_TOKEN_HEADER} 头`,
    });
    return 'done';
  }
  const isViewer = matched === ctx.readonly && matched !== ctx.expected;
  if (isViewer && ((req as AuthedRequest).tenantId ?? 'default') !== readonlyTenant()) {
    return deny(ctx, res, kernel, store, 'tenant-scope-denied', 403, 'Forbidden: 只读 token 无权访问该租户');
  }
  (req as AuthedRequest).apiRole = isViewer ? 'readonly' : 'admin';
  limiter.recordSuccess(ctx.clientKey);
  if (ctx.expected && ctx.provided && kernel)
    auditAuthorizationGrant(
      kernel,
      { subject: isViewer ? 'api-token:viewer' : 'api-token', capability: ctx.capability, object: ctx.auditObject },
      store,
    );
  return 'next';
}

/** 限流 → 已登记 token → 静态凭据；顺序与既有语义一致。 */
function evaluateGuard(
  ctx: GuardContext,
  req: express.Request,
  res: express.Response,
  kernel: Kernel | undefined,
  store: Store | undefined,
  limiter: CredentialFailureLimiter,
): GuardOutcome {
  // trusted/remote 下「服务端没配 token」也要拒绝（防御性兜底）；local 门关闭 = 完全放行（既有语义）
  if (ctx.accepted.length === 0 && !ctx.config.authRequired && !ctx.provided) {
    if (kernel) auditAuthorizationGrant(kernel, { subject: 'local-client', capability: ctx.capability, object: ctx.auditObject }, store);
    return 'next'; // 本机免 token 模式仍记录通过来源校验的变更
  }
  const retryAfter = limiter.retryAfterMs(ctx.clientKey);
  if (retryAfter > 0) {
    res.setHeader('Retry-After', String(Math.ceil(retryAfter / 1000)));
    res.status(429).json({ error: '凭据失败次数过多，请稍后重试' });
    return 'done';
  }
  const registered = ctx.provided && store ? store.findApiToken(ctx.provided) : undefined;
  if (registered) return authorizeRegisteredToken(ctx, req, res, kernel, store, limiter, registered);
  return authorizeStaticCredential(ctx, req, res, kernel, store, limiter);
}

/**
 * 中间件：变更类请求（POST/PATCH/PUT/DELETE，/api 前缀内）必须携带匹配头。
 * 本地未配置 token 且未携带凭据时放行；显式凭据始终校验角色与租户。
 */
export function createApiTokenGuard(
  kernel?: Kernel,
  store?: Store,
  limiter: CredentialFailureLimiter = new CredentialFailureLimiter(),
  deployConfig?: DeployConfig,
): express.RequestHandler {
  const config = deployConfig ?? LOCAL_DEFAULT;
  return (req, res, next) => {
    const ctx = buildGuardContext(req, config);
    if (!ctx.mutating && !methodRequiresAuth(config) && !ctx.provided) return next();
    const outcome = evaluateGuard(ctx, req, res, kernel, store, limiter);
    if (outcome === 'next') next();
  };
}
