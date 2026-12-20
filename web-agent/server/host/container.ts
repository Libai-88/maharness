import type { Kernel } from '../../kernel';
import type { ModelCallScope } from '../../kernel/model-call';
import type { ProviderDef, ToolDef } from '../../kernel/types';
import type { Store } from '../db';
import { AutomationService } from '../automations';
import { ExperienceService } from '../experience';
import { tenantSandboxRoot } from '../tenant-workspace';

export interface HostServices {
  automations: AutomationService;
  experience: ExperienceService;
  automationTools: ToolDef[];
  runTools: () => ToolDef[];
}

/**
 * Explicit host-service composition boundary.
 *
 * Product services in this module are intentionally not plugins: they own
 * durable Run/tenant facts and must be constructed once for the host process.
 * Plugins continue to enter through kernel/plugin-api; first-party core plugins
 * use kernel/core-sdk. Routes receive narrow ports (server/host/ports.ts) instead
 * of constructing their own instances.
 */
export function createHostServices(kernel: Kernel, store: Store, modelScope?: () => ModelCallScope): HostServices {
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
    ...(modelScope ? { modelScope } : {}),
    now: Date.now,
  });
  const runTools = (): ToolDef[] => [...kernel.plugins.capabilities('tool').map((capability) => capability.tool), ...automationTools];
  return { automations, experience, automationTools, runTools };
}
