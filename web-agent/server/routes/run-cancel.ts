/** 运行取消路由：HTTP 取消请求经观测包装后转给 RunService，记录跨进程确认耗时与失败分类。 */
import type { Express, NextFunction, Request, Response } from 'express';
import type { RunService } from '../run-service';
import { observeCancellation } from '../cancel-observability';
import { tenantIdOf } from './shared';

type Wrap = (fn: (req: Request, res: Response) => unknown) => (req: Request, res: Response, next: NextFunction) => void;

export function registerRunCancelRoute(app: Express, service: RunService, wrap: Wrap, id: (req: Request) => string): void {
  app.post(
    '/api/v2/runs/:id/cancel',
    wrap((req, res) => {
      const startedAt = Date.now();
      const resumable = req.body?.resumable === true;
      const tenantId = tenantIdOf(req);
      const result = observeCancellation({ runId: id(req), tenantId, resumable, startedAt }, () =>
        service.cancel(id(req), tenantId, resumable),
      );
      res.json(result);
    }),
  );
}
