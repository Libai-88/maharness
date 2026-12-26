import type { Kernel } from '../../kernel';
import type { ModelCallScope } from '../../kernel/model-call';
import type { ProviderDef, ToolDef } from '../../kernel/types';
import type { Store } from '../db';
import { AutomationService } from '../automations';
import { ExperienceService } from '../experience';
import { tenantSandboxRoot } from '../tenant-workspace';
import type { MemoryAdminService } from './adapters/memory';

/** Durable host services are scoped to one server instance. */
export function createHostServices(kernel: Kernel, store: Store, modelScope: () => ModelCallScope) {
  const automations = new AutomationService(
    store,
    (tenant) => tenantSandboxRoot(kernel.config.get<string>('sandboxRoot', kernel.rootDir), tenant),
    Date.now,
    {
      filePollMs: kernel.config.get<number>('automation.filePollMs', 5_000),
      urlPollMs: kernel.config.get<number>('automation.urlPollMs', 300_000),
    },
  );
  const automationTools = automations.tools();
  const experience = new ExperienceService({
    store,
    providers: () => {
      const chat = kernel.plugins.resolveService('service:chat') as { providers?: ProviderDef[] } | undefined;
      return chat?.providers ?? [];
    },
    emit: (type, data, traceId) => kernel.bus.emit({ type, data, ...(traceId ? { traceId } : {}), ts: Date.now() }),
    modelScope,
    now: Date.now,
  });
  const memory = kernel.plugins.resolveService('service:memory') as MemoryAdminService | undefined;
  const runTools = (): ToolDef[] => [...kernel.plugins.capabilities('tool').map((capability) => capability.tool), ...automationTools];
  return { automations, experience, ...(memory ? { memory } : {}), runTools };
}
