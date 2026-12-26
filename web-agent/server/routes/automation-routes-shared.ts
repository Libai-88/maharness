import type { RiskPolicyHint } from '../../contracts/api';
import { AutomationError, type AutomationDefinition } from '../automations';
import { classifyAutomationRisk } from '../evidence/risk';
import type { AutomationDeliveryPort, AutomationPort, AutomationReadPort, AutomationRunPort, AutomationWritePort } from '../host/ports';

export type AutomationPorts = {
  read: AutomationReadPort;
  write: AutomationWritePort;
  run: AutomationRunPort;
  delivery: AutomationDeliveryPort;
};

export function sendAutomationError(res: { status(code: number): { json(body: unknown): unknown } }, error: unknown): void {
  if (error instanceof AutomationError) {
    res.status(error.status).json({ code: error.code, error: error.message });
    return;
  }
  res.status(500).json({ code: 'AUTOMATION_ERROR', error: error instanceof Error ? error.message : String(error) });
}

export function automationRevision(body: unknown): number {
  const value = Number((body as { revision?: unknown } | undefined)?.revision);
  if (!Number.isInteger(value) || value < 1) throw new AutomationError(400, 'INVALID_REVISION', '请携带读取到的 revision');
  return value;
}

export type AutomationWithRisk = AutomationDefinition & { riskHint: RiskPolicyHint };

/** 自动化路由响应附带确定性风险提示：只提示与建议验证，不改写确认状态、不阻断创建。 */
function withRisk(item: AutomationDefinition): AutomationWithRisk {
  return { ...item, riskHint: classifyAutomationRisk(item) };
}

export function automationPorts(service: AutomationPort | undefined): AutomationPorts | undefined {
  if (!service) return undefined;
  const read: AutomationReadPort = {
    list: (tenantId) => service.list(tenantId).map(withRisk),
    get: (tenantId, id) => withRisk(service.get(tenantId, id)),
    occurrences: (tenantId, automationId) => service.occurrences(tenantId, automationId),
  };
  const write: AutomationWritePort = {
    create: (tenantId, input, actor, sourceSessionId) => withRisk(service.create(tenantId, input, actor, sourceSessionId)),
    update: (tenantId, id, expectedRevision, patch, actor) => withRisk(service.update(tenantId, id, expectedRevision, patch, actor)),
    confirm: (tenantId, id, expectedRevision) => withRisk(service.confirm(tenantId, id, expectedRevision)),
    pause: (tenantId, id, expectedRevision) => withRisk(service.pause(tenantId, id, expectedRevision)),
    resume: (tenantId, id, expectedRevision) => withRisk(service.resume(tenantId, id, expectedRevision)),
    cancel: (tenantId, id, expectedRevision) => withRisk(service.cancel(tenantId, id, expectedRevision)),
  };
  const run: AutomationRunPort = service;
  const delivery: AutomationDeliveryPort = service;
  return { read, write, run, delivery };
}
