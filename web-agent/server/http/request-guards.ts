/**
 * server/http/request-guards.ts —— 请求级公共中间件与安全姿态端点。
 *
 * 从 server/index.ts 拆出的启动期装配单元：
 *  ① API-01 统一响应/错误外壳；② Host/Origin 白名单；③ 租户作用域；④ /api/security 只读姿态。
 * 只做顺序安装，不持有业务状态；具体路由注册仍在 routes/ 与 index.ts 编排。
 */
import type express from 'express';
import type { Kernel } from '../../kernel';
import type { Store } from '../db';
import type { DeployConfig } from '../deploy-mode';
import { validateAgainstSchema } from '../../kernel/validate';
import { apiContractFor, setApiSchemaHeaders } from '../api-contract';
import { auditExportFilename, auditToCsv, parseAuditHttpQuery } from './audit-export';
import { auditAuthorizationDenial } from '../security-policy';
import type { resolveSecretKey } from '../secrets';
import { approvalTokenRequired } from '../routes/approvals';
import { policyPosture } from '../routes/rules';
import { MUTATION_TOKEN_HEADER, TENANT_HEADER, requiredApiToken, tenantFromRequest } from './api-token';

type KeyInfo = ReturnType<typeof resolveSecretKey>;

const ERROR_CODES_BY_STATUS: Record<number, string> = {
  400: 'invalid_request',
  401: 'unauthorized',
  403: 'forbidden',
  428: 'precondition_required',
  404: 'not_found',
  409: 'conflict',
  429: 'rate_limited',
  500: 'internal_error',
  503: 'service_unavailable',
};

/** 成功响应按契约 schema 校验；不符合时改为 500 响应，而不是把坏数据发出去。 */
function enforceResponseSchema(req: express.Request, kernel: Kernel, body: unknown): unknown {
  const contract = apiContractFor(req.method, req.path);
  let schema = contract?.schema;
  if (!schema && req.path.startsWith('/api/plugins/')) {
    const [, , , pluginId, ...parts] = req.path.split('/');
    const api = kernel.plugins.get(pluginId)?.caps.find((cap) => cap.kind === 'api');
    if (api?.kind === 'api') schema = api.api.responses?.[`${req.method} /${parts.slice(1).join('/')}`];
  }
  if (!schema) return body;
  const issues = validateAgainstSchema(body, schema);
  if (!issues.length) return body;
  return { schemaVersion: 1, ok: false, code: 'response_schema_invalid', error: '响应不符合已登记的 API schema', issues };
}

/** 错误响应补齐 schemaVersion/ok/code 外壳，保留既有 error 文案。 */
function normalizeErrorBody(statusCode: number, body: unknown): unknown {
  if (statusCode < 400 || !body || typeof body !== 'object' || Array.isArray(body)) return body;
  const value = body as Record<string, unknown>;
  if (typeof value.error !== 'string' || value.schemaVersion !== undefined) return body;
  return { schemaVersion: 1, ok: false, code: ERROR_CODES_BY_STATUS[statusCode] ?? 'request_failed', ...value };
}

/** API-01：统一错误外壳与成功响应 schema 校验（包装 res.json，覆盖拆分后的全部路由）。 */
export function installResponseEnvelope(app: express.Express, kernel: Kernel): void {
  app.use((req, res, next) => {
    if (!req.path.startsWith('/api')) return next();
    setApiSchemaHeaders(res);
    const originalJson = res.json.bind(res);
    res.json = ((raw: unknown) => {
      let body = raw;
      if (res.statusCode < 400) {
        body = enforceResponseSchema(req, kernel, body);
      }
      return originalJson(normalizeErrorBody(res.statusCode, body));
    }) as typeof res.json;
    next();
  });
}

function allowedHostsFor(port: number, deployConfig: DeployConfig): Set<string> {
  const hosts = [`localhost:${port}`, `127.0.0.1:${port}`, `[::1]:${port}`];
  if (deployConfig.mode !== 'remote') return new Set(hosts);
  for (const host of (process.env.MAHARNESS_ALLOWED_HOSTS ?? '').split(',')) if (host.trim()) hosts.push(host.trim().toLowerCase());
  return new Set(hosts);
}

function allowedOriginsFor(port: number, deployConfig: DeployConfig): Set<string> {
  const devPort = process.env.DEV_ORIGIN_PORT ?? '5173';
  const origins = [`http://localhost:${port}`, `http://127.0.0.1:${port}`, `http://localhost:${devPort}`, `http://127.0.0.1:${devPort}`];
  if (deployConfig.mode !== 'remote') return new Set(origins);
  for (const origin of (process.env.MAHARNESS_ALLOWED_ORIGINS ?? '').split(',')) if (origin.trim()) origins.push(origin.trim());
  return new Set(origins);
}

/**
 * C-S1 监听与请求校验（最高优先：防 DNS rebinding / 跨源滥用）。
 * local/trusted：只绑回环 + Host 精确匹配 + Origin 白名单；remote 按环境变量放开域名/来源。
 */
export function installSourceGuards(
  app: express.Express,
  opts: { port: number; deployConfig: DeployConfig; kernel: Kernel; store: Store },
): void {
  const { port, deployConfig, kernel, store } = opts;
  const allowedHosts = allowedHostsFor(port, deployConfig);
  const allowedOrigins = allowedOriginsFor(port, deployConfig);
  app.use((req, res, next) => {
    const capability = `http:${String(req.method).toLowerCase()}`;
    const object = `/api/${req.path.split('/')[2] ?? ''}`;
    if (!allowedHosts.has(String(req.headers.host ?? '').toLowerCase())) {
      auditAuthorizationDenial(kernel, { subject: 'anonymous', capability, object, reason: 'source-host-denied' }, store);
      return res.status(403).json({ error: 'Forbidden: Host 头不在本机白名单' });
    }
    const origin = req.headers.origin;
    if (origin !== undefined && !allowedOrigins.has(origin)) {
      auditAuthorizationDenial(kernel, { subject: 'anonymous', capability, object, reason: 'source-origin-denied' }, store);
      return res.status(403).json({ error: 'Forbidden: Origin 不在白名单' });
    }
    next();
  });
}

/** OPS-01：租户作用域（先于鉴权与业务路由；缺省 default 保持兼容）。 */
export function installTenantScope(app: express.Express, store: Store): void {
  app.use('/api', (req, _res, next) => {
    (req as express.Request & { tenantId?: string }).tenantId = tenantFromRequest(req);
    next();
  });
  app.use('/api', (req, res, next) => {
    const tenantId = (req as express.Request & { tenantId?: string }).tenantId ?? 'default';
    if (!store.hasTenant(tenantId)) return res.status(404).json({ error: `租户不存在: ${tenantId}` });
    next();
  });
}

function securityPosture(kernel: Kernel, store: Store, deployConfig: DeployConfig, keyInfo: KeyInfo) {
  return {
    bind: deployConfig.bindHost,
    deployMode: deployConfig.mode,
    tls: !!deployConfig.tls,
    // 变更类端点是否需要 x-maharness-token
    mutationAuthRequired: requiredApiToken().length > 0,
    mutationTokenHeader: MUTATION_TOKEN_HEADER,
    // 审批一次性凭据是否强制（见 routes/approvals.ts 的 A6-1 说明）
    approvalTokenRequired: approvalTokenRequired(),
    masterKey: {
      state: keyInfo.state,
      available: !!keyInfo.key,
      path: keyInfo.path,
      message: keyInfo.message,
      backupPath: keyInfo.backupPath ?? null,
    },
    credentials: store.keyStatus(),
    // A6-3：当前策略是否已把全部工具的审批门整体放行（rules 服务不可用时 available:false）
    policy: policyPosture(kernel),
  };
}

/**
 * A6/A7 安全姿态只读端点：把「当前哪些门是开着的、密钥是否可用」说清楚。
 * 只读、无副作用、不含任何密钥材料（token / api_key / secret.key 一律不外泄）。
 */
export function installSecurityRoutes(
  app: express.Express,
  opts: { kernel: Kernel; store: Store; deployConfig: DeployConfig; keyInfo: KeyInfo },
): void {
  const { kernel, store, deployConfig, keyInfo } = opts;
  app.get('/api/security', (_req, res) => {
    res.json(securityPosture(kernel, store, deployConfig, keyInfo));
  });

  app.get('/api/security/audit', (req, res) => {
    const parsed = parseAuditHttpQuery(req.query as Record<string, unknown>);
    if (!parsed.ok) return res.status(400).json({ error: parsed.error });
    const page = store.queryAuthorizationAudit(parsed.value);
    res.setHeader('Cache-Control', 'no-store');
    if (parsed.value.format === 'csv') {
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('Content-Disposition', `attachment; filename="${auditExportFilename()}"`);
      return res.send(auditToCsv(page.events));
    }
    res.json({ ...page, generatedAt: Date.now() });
  });
}

/** 插件 API 能力：动态分发（每次请求取当前插件实例），插件热重载后新路由立即生效。 */
export function installPluginApi(app: express.Express, kernel: Kernel): void {
  app.use('/api/plugins/:pluginId', (req, res, next) => {
    const inst = kernel.plugins.get(req.params.pluginId);
    const api = inst?.caps.find((c) => c.kind === 'api');
    if (!inst || !api || api.kind !== 'api') {
      return res.status(404).json({ error: '插件不存在或未提供 API 能力' });
    }
    const router = api.api.router as unknown as (req: express.Request, res: express.Response, next: express.NextFunction) => unknown;
    // 异步插件 router 的 rejected Promise 必须显式交给 Express 错误中间件。
    try {
      const ret = router(req, res, next);
      if (ret && typeof (ret as Promise<unknown>).catch === 'function') (ret as Promise<unknown>).catch(next);
    } catch (err) {
      next(err);
    }
  });
}

/** 租户 token 头常量转发，供调用方按语义导入而不必依赖 api-token 模块。 */
export { TENANT_HEADER };
