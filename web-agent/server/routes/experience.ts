import type { Express, NextFunction, Request, Response } from 'express';
import { ExperienceError } from '../experience';
import type { AIUserReviewRequest, FindingStatus } from '../experience-store';
import type { ExperienceFindingPort, ExperiencePort, ExperienceReviewReadPort, ExperienceReviewWritePort } from '../host/ports';
import { tenantIdOf, type RouteDeps } from './shared';

const FINDING_STATUSES = new Set<FindingStatus>(['new', 'triaged', 'reproduced', 'fixing', 'verifying', 'closed', 'wont_fix', 'reopened']);

interface EvolveExperienceService {
  proposeFromFinding: (
    input: {
      name: string;
      description: string;
      reason: string;
      findingId: string;
      severity: string;
      evidenceRefs: string[];
      sourceRunIds: string[];
      regressionId?: string;
    },
    tenantId: string,
  ) => { id: string } | undefined;
}

function requestOf(req: Request): AIUserReviewRequest {
  const body = (req.body ?? {}) as Record<string, unknown>;
  const requestKey = req.get('Idempotency-Key') ?? (typeof body.requestKey === 'string' ? body.requestKey : undefined);
  if (requestKey !== undefined && (!requestKey.trim() || requestKey.length > 100))
    throw new ExperienceError(400, 'INVALID_IDEMPOTENCY_KEY', '幂等标识不能为空且不能超过 100 字');
  return {
    runIds: Array.isArray(body.runIds) ? (body.runIds as string[]) : [],
    ...(typeof body.providerId === 'string' ? { providerId: body.providerId } : {}),
    ...(typeof body.model === 'string' ? { model: body.model } : {}),
    ...(requestKey ? { requestKey } : {}),
  };
}

function experiencePorts(service: ExperiencePort | undefined) {
  if (!service) throw new Error('Experience host service unavailable');
  return {
    service,
    reviewRead: service as ExperienceReviewReadPort,
    reviewWrite: service as ExperienceReviewWritePort,
    findings: service as ExperienceFindingPort,
  };
}

function limitOf(req: Request, fallback = 100) {
  const value = Number(req.query.limit ?? fallback);
  if (!Number.isSafeInteger(value) || value < 1 || value > 500) throw new ExperienceError(400, 'INVALID_LIMIT', '读取数量必须为 1 至 500');
  return value;
}

type ExperienceCtx = ReturnType<typeof experiencePorts> & { deps: RouteDeps };

function requireWrite(req: Request): void {
  if ((req as Request & { apiRole?: string }).apiRole === 'readonly') {
    throw new ExperienceError(403, 'USER_AUTHORIZATION_REQUIRED', 'AI 使用复盘需要用户写权限');
  }
}

function estimateReview(req: Request, res: Response, c: ExperienceCtx): void {
  requireWrite(req);
  res.json(c.reviewWrite.estimate(requestOf(req), tenantIdOf(req)));
}

function createReview(req: Request, res: Response, c: ExperienceCtx): void {
  requireWrite(req);
  res.status(202).json({ review: c.reviewWrite.create(requestOf(req), tenantIdOf(req)) });
}

function listReviews(req: Request, res: Response, c: ExperienceCtx): void {
  const runId = typeof req.query.runId === 'string' ? req.query.runId : undefined;
  res.json({ reviews: c.reviewRead.list(tenantIdOf(req), limitOf(req), runId) });
}

function getReview(req: Request, res: Response, c: ExperienceCtx): void {
  const tenantId = tenantIdOf(req);
  const review = c.reviewRead.review(String(req.params.id), tenantId);
  const found = c.deps.store.experience.findings(tenantId, undefined, 500).filter((item) => item.reviewId === review.id);
  res.json({ review, audits: c.reviewRead.audits(review.id, tenantId), findings: found });
}

function cancelReview(req: Request, res: Response, c: ExperienceCtx): void {
  requireWrite(req);
  res.json({ review: c.reviewWrite.cancel(String(req.params.id), tenantIdOf(req)) });
}

function deepenReview(req: Request, res: Response, c: ExperienceCtx): void {
  requireWrite(req);
  res.status(202).json({ review: c.reviewWrite.deepen(String(req.params.id), tenantIdOf(req)) });
}

async function auditReview(req: Request, res: Response, c: ExperienceCtx): Promise<void> {
  requireWrite(req);
  const audit = await c.reviewWrite.audit(String(req.params.id), tenantIdOf(req), {
    ...(typeof req.body?.providerId === 'string' ? { providerId: req.body.providerId } : {}),
    ...(typeof req.body?.model === 'string' ? { model: req.body.model } : {}),
  });
  res.status(201).json({ audit });
}

function calibrateReview(req: Request, res: Response, c: ExperienceCtx): void {
  requireWrite(req);
  const audit = c.reviewWrite.calibrate(String(req.params.id), tenantIdOf(req), {
    verdict: req.body?.verdict,
    summary: req.body?.summary,
    dimensions: req.body?.dimensions,
  });
  res.status(201).json({ audit });
}

function adoptSuggestion(req: Request, res: Response, c: ExperienceCtx): void {
  requireWrite(req);
  res.status(201).json({ finding: c.reviewWrite.adoptSuggestion(String(req.params.id), String(req.params.suggestionId), tenantIdOf(req)) });
}

function listFindings(req: Request, res: Response, c: ExperienceCtx): void {
  const rawStatus = typeof req.query.status === 'string' ? req.query.status : undefined;
  if (rawStatus && !FINDING_STATUSES.has(rawStatus as FindingStatus)) {
    throw new ExperienceError(400, 'INVALID_FINDING_STATUS', '体验问题状态无效');
  }
  res.json({ findings: c.findings.findings(tenantIdOf(req), rawStatus as FindingStatus | undefined, limitOf(req)) });
}

function patchFinding(req: Request, res: Response, c: ExperienceCtx): void {
  requireWrite(req);
  const status = req.body?.status;
  if (typeof status !== 'string' || !FINDING_STATUSES.has(status as FindingStatus)) {
    throw new ExperienceError(400, 'INVALID_FINDING_STATUS', '体验问题状态无效');
  }
  const finding = c.findings.updateFinding(
    String(req.params.id),
    tenantIdOf(req),
    status as FindingStatus,
    typeof req.body?.statusNote === 'string' ? req.body.statusNote : undefined,
  );
  res.json({ finding });
}

function reproduceFinding(req: Request, res: Response, c: ExperienceCtx): void {
  requireWrite(req);
  const result = c.findings.reproduceFinding(
    String(req.params.id),
    tenantIdOf(req),
    typeof req.body?.expected === 'string' ? req.body.expected : undefined,
  );
  res.status(201).json(result);
}

function verifyFinding(req: Request, res: Response, c: ExperienceCtx): void {
  requireWrite(req);
  const outcome = req.body?.outcome;
  if (outcome !== 'passed' && outcome !== 'failed') {
    throw new ExperienceError(400, 'INVALID_REGRESSION_RESULT', '回归结果必须为 passed 或 failed');
  }
  const runId = typeof req.body?.runId === 'string' ? req.body.runId.trim() : '';
  const summary = typeof req.body?.summary === 'string' ? req.body.summary : '';
  if (!runId) throw new ExperienceError(400, 'INVALID_REGRESSION_RESULT', '回归结果必须绑定验证运行');
  res.status(201).json(c.findings.recordRegressionResult(String(req.params.id), tenantIdOf(req), { outcome, runId, summary }));
}

function evolveFinding(req: Request, res: Response, c: ExperienceCtx): void {
  requireWrite(req);
  const evolve = c.deps.kernel.plugins.resolveService('service:evolve') as EvolveExperienceService | undefined;
  if (!evolve?.proposeFromFinding) throw new ExperienceError(503, 'EVOLVE_UNAVAILABLE', '自进化提案服务不可用');
  const tenantId = tenantIdOf(req);
  const finding = c.findings.evolveFinding(String(req.params.id), tenantId, (input) => evolve.proposeFromFinding(input, tenantId));
  res.status(201).json({ finding });
}

function errorHandler(handler: (req: Request, res: Response) => unknown) {
  return (req: Request, res: Response, next: NextFunction) => {
    try {
      Promise.resolve(handler(req, res)).catch((error) => {
        if (error instanceof ExperienceError) res.status(error.status).json({ code: error.code, error: error.message });
        else next(error);
      });
    } catch (error) {
      if (error instanceof ExperienceError) res.status(error.status).json({ code: error.code, error: error.message });
      else next(error);
    }
  };
}

function routeRegistrar(app: Express, ctx: ExperienceCtx) {
  const wrap = (handler: (req: Request, res: Response, c: ExperienceCtx) => unknown) => errorHandler((req, res) => handler(req, res, ctx));
  return {
    post: (path: string, handler: (req: Request, res: Response, c: ExperienceCtx) => unknown) => app.post(path, wrap(handler)),
    get: (path: string, handler: (req: Request, res: Response, c: ExperienceCtx) => unknown) => app.get(path, wrap(handler)),
    patch: (path: string, handler: (req: Request, res: Response, c: ExperienceCtx) => unknown) => app.patch(path, wrap(handler)),
  };
}

export function registerExperienceRoutes(app: Express, deps: RouteDeps): ExperiencePort {
  const ctx: ExperienceCtx = { ...experiencePorts(deps.experience), deps };
  const routes = routeRegistrar(app, ctx);
  routes.post('/api/experience/reviews/estimate', estimateReview);
  routes.post('/api/experience/reviews', createReview);
  routes.get('/api/experience/reviews', listReviews);
  routes.get('/api/experience/reviews/:id', getReview);
  routes.post('/api/experience/reviews/:id/cancel', cancelReview);
  routes.post('/api/experience/reviews/:id/deepen', deepenReview);
  routes.post('/api/experience/reviews/:id/audit', auditReview);
  routes.post('/api/experience/reviews/:id/calibrate', calibrateReview);
  routes.post('/api/experience/reviews/:id/suggestions/:suggestionId/adopt', adoptSuggestion);
  routes.get('/api/experience/findings', listFindings);
  routes.patch('/api/experience/findings/:id', patchFinding);
  routes.post('/api/experience/findings/:id/reproduce', reproduceFinding);
  routes.post('/api/experience/findings/:id/verify', verifyFinding);
  routes.post('/api/experience/findings/:id/evolve', evolveFinding);
  return ctx.service;
}
