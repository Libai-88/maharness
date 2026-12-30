import { type Express, json as expressJson } from 'express';
import { join } from 'node:path';
import {
  clearSessionGrants,
  configureSandboxSettingsPersistence,
  decideSandboxEscalationRequest,
  getSandboxHostStatus,
  requestSandboxEscalation,
  terminateAllSandboxes,
  updateSandboxHostSettings,
} from '../../sandbox/host-service';
import { OsSandboxedExecutor } from '../../sandbox/sandboxed-executor';
import type { DeniedResource, SandboxLevel } from '../../sandbox/types';

function cleanResource(input: unknown): DeniedResource | null {
  if (!input || typeof input !== 'object') return null;
  const r = input as Record<string, unknown>;
  if (r.kind !== 'path' && r.kind !== 'network' && r.kind !== 'process') return null;
  if (typeof r.value !== 'string' || !r.value.trim()) return null;
  return { kind: r.kind, value: r.value.trim().slice(0, 1000), operation: typeof r.operation === 'string' ? r.operation : 'write' };
}

function registerSandboxControlRoutes(app: Express): void {
  app.get('/api/sandbox/status', (_req, res) => {
    res.json(getSandboxHostStatus());
  });
  app.post('/api/sandbox/config', (req, res) => {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const next = updateSandboxHostSettings({
      defaultLevel: body.defaultLevel as SandboxLevel | undefined,
      envMode: body.envMode as 'scrub-secrets' | 'strict-allowlist' | undefined,
      maxJobMemoryBytes: body.maxJobMemoryBytes !== undefined ? Number(body.maxJobMemoryBytes) : undefined,
      maxActiveProcesses: body.maxActiveProcesses !== undefined ? Number(body.maxActiveProcesses) : undefined,
      backgroundSandboxEnabled: typeof body.backgroundSandboxEnabled === 'boolean' ? body.backgroundSandboxEnabled : undefined,
      processSandboxEnabled: typeof body.processSandboxEnabled === 'boolean' ? body.processSandboxEnabled : undefined,
    });
    res.json({ ok: true, settings: next });
  });
  app.post('/api/sandbox/terminate-all', (_req, res) => {
    const result = terminateAllSandboxes();
    res.json({ ok: true, ...result, activeCount: getSandboxHostStatus().activeCount });
  });
}

function registerSandboxEscalationRoutes(app: Express): void {
  app.post('/api/sandbox/escalations', (req, res) => {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const resource = cleanResource(body.deniedResource);
    if (!resource) {
      res.status(400).json({ ok: false, error: 'deniedResource 必须包含 kind(path|network|process) 与 value' });
      return;
    }
    const item = requestSandboxEscalation({
      sessionKey: typeof body.sessionKey === 'string' && body.sessionKey ? body.sessionKey : 'default-session',
      deniedResource: resource,
      reason: typeof body.reason === 'string' ? body.reason : undefined,
    });
    res.json({ ok: true, escalation: item });
  });
  app.post('/api/sandbox/escalations/:id/decide', (req, res) => {
    const item = decideSandboxEscalationRequest(String(req.params.id ?? ''), req.body?.approved === true);
    if (!item) {
      res.status(404).json({ ok: false, error: '提权申请不存在' });
      return;
    }
    res.json({ ok: true, escalation: item });
  });
  app.post('/api/sandbox/grants/clear', (req, res) => {
    clearSessionGrants(typeof req.body?.sessionKey === 'string' ? req.body.sessionKey : undefined);
    res.json({ ok: true });
  });
}

export function registerSandboxRoutes(app: Express): void {
  configureSandboxSettingsPersistence(join(process.env.AGENT_DATA_DIR || join(process.cwd(), 'data'), 'sandbox-settings.json'));
  app.use('/api/sandbox', expressJson({ limit: '256kb' }));
  registerSandboxControlRoutes(app);
  registerSandboxEscalationRoutes(app);
  app.post('/api/sandbox/test-run', async (req, res) => {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const level: SandboxLevel = body.sandboxLevel === 'L0' || body.sandboxLevel === 'L2' ? body.sandboxLevel : 'L1';
    const cwd = typeof body.cwd === 'string' && body.cwd ? body.cwd : process.cwd();
    try {
      const r = await new OsSandboxedExecutor().execute({
        kind: body.kind === 'process' ? 'process' : 'shell',
        command: typeof body.command === 'string' ? body.command.slice(0, 4000) : 'Write-Output ok',
        argv: Array.isArray(body.argv) ? body.argv.map(String) : undefined,
        cwd,
        sandboxLevel: level,
        timeoutMs: typeof body.timeoutMs === 'number' ? Math.min(Math.max(body.timeoutMs, 500), 60_000) : 15_000,
        sessionKey: typeof body.sessionKey === 'string' ? body.sessionKey : cwd,
        writableDirs: Array.isArray(body.writableDirs) ? body.writableDirs.map(String) : undefined,
      });
      res.json({
        ok: r.code === 0,
        code: r.code,
        stdout: r.stdout,
        stderr: r.stderr,
        denied: r.denied,
        sandboxLevel: r.sandboxLevel,
        durationMs: r.durationMs,
        lowIntegrityApplied: r.lowIntegrityApplied,
      });
    } catch (err) {
      res.status(500).json({ ok: false, error: err instanceof Error ? err.message : String(err) });
    }
  });
}
