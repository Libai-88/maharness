import { AutomationError } from '../automations';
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

export function automationPorts(service: AutomationPort | undefined): AutomationPorts | undefined {
  if (!service) return undefined;
  return {
    read: service as AutomationReadPort,
    write: service as AutomationWritePort,
    run: service as AutomationRunPort,
    delivery: service as AutomationDeliveryPort,
  };
}
