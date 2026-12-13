/** 运行文件回滚路由：按轮快照列表与 dry-run/apply。 */
import type { Express, NextFunction, Request, Response } from 'express';
import type { RunService } from '../run-service';
import { RunError } from '../run-service';
import { RUN_TERMINAL } from '../../kernel/run';
import { SnapshotConflictError, type RewindPlan, type WorkspaceSnapshots } from '../store/workspace-snapshots';
import type { RouteDeps } from './shared';
import { tenantIdOf } from './shared';

export interface RunRouteContext {
  wrap: (fn: (req: Request, res: Response) => unknown) => (req: Request, res: Response, next: NextFunction) => void;
  id: (req: Request) => string;
}

function fileUndoConfigured(deps: RouteDeps, run: { harnessProfile?: string }): boolean {
  return deps.kernel.config.get<boolean>('files.undo.enabled', run.harnessProfile === 'freehand');
}

function enabledSnapshots(deps: RouteDeps, run: { harnessProfile?: string }): WorkspaceSnapshots {
  const snapshots = deps.workspaceSnapshots;
  if (!snapshots) throw new RunError(503, 'SNAPSHOT_UNAVAILABLE', '文件快照服务未启用');
  if (!fileUndoConfigured(deps, run)) throw new RunError(409, 'FILE_UNDO_DISABLED', '文件回滚未启用');
  return snapshots;
}

async function listFileTurns(req: Request, res: Response, deps: RouteDeps, service: RunService): Promise<void> {
  const run = service.get(String(req.params.id), tenantIdOf(req));
  if (run.parentId) throw new RunError(409, 'CHILD_RUN_FILES', '子任务文件改动随父任务回滚');
  const snapshots = deps.workspaceSnapshots;
  if (!snapshots) throw new RunError(503, 'SNAPSHOT_UNAVAILABLE', '文件快照服务未启用');
  const configured = fileUndoConfigured(deps, run);
  const data = await snapshots.list(run.id);
  res.json({
    ...data,
    enabled: configured && data.enabled,
    ...(data.reason ? { reason: data.reason } : configured ? {} : { reason: '文件回滚未启用' }),
  });
}

async function rewindFiles(req: Request, res: Response, deps: RouteDeps, service: RunService, id: string): Promise<void> {
  const role = (req as Request & { apiRole?: string }).apiRole;
  if (role === 'readonly') throw new RunError(403, 'USER_AUTHORIZATION_REQUIRED', '需要用户写权限');
  const run = service.get(id, tenantIdOf(req));
  if (run.parentId) throw new RunError(409, 'CHILD_RUN_FILES', '子任务文件改动随父任务回滚');
  if (!RUN_TERMINAL.has(run.status)) throw new RunError(409, 'RUN_ACTIVE', '任务结束后才能回滚文件');
  const snapshots = enabledSnapshots(deps, run);
  const turn = Number(req.body?.turn);
  if (!Number.isSafeInteger(turn) || turn < 0) throw new RunError(400, 'INVALID_TURN', '轮次必须是非负整数');
  const dryRun = req.body?.dryRun !== false;
  let plan: RewindPlan;
  try {
    plan = dryRun
      ? await snapshots.plan(run.id, turn, run.authorization.workspace)
      : await snapshots.apply(run.id, turn, run.authorization.workspace);
  } catch (error) {
    if (error instanceof SnapshotConflictError) {
      res.status(409).json({ ok: false, code: 'REWIND_CONFLICT', error: error.message, plan: error.plan });
      return;
    }
    throw error;
  }
  if (!dryRun) {
    service.publish(
      deps.store.runs.append(run.id, 'files_rewound', {
        turn,
        restored: 'restored' in plan ? plan.restored : 0,
        deleted: 'deleted' in plan ? plan.deleted : 0,
        merged: 'merged' in plan ? plan.merged : 0,
      }),
    );
  }
  res.json({
    ok: true,
    dryRun,
    plan,
    ...(dryRun
      ? {}
      : {
          restored: (plan as RewindPlan & { restored?: number }).restored,
          deleted: (plan as RewindPlan & { deleted?: number }).deleted,
          merged: (plan as RewindPlan & { merged?: number }).merged,
        }),
  });
}

/** 文件回滚是跨轮能力：子任务随父任务，运行中不允许，缺少快照服务直接 503。 */
export function registerRunFileRoutes(app: Express, deps: RouteDeps, service: RunService, ctx: RunRouteContext): void {
  const { wrap, id } = ctx;
  app.get(
    '/api/v2/runs/:id/file-turns',
    wrap((req, res) => listFileTurns(req, res, deps, service)),
  );
  app.post(
    '/api/v2/runs/:id/file-rewind',
    wrap((req, res) => rewindFiles(req, res, deps, service, id(req))),
  );
}
