import type { Kernel } from '../../kernel';
import type { ModelCallScope } from '../../kernel/model-call';
import type { ProviderDef, ToolDef } from '../../kernel/types';
import type { Store } from '../db';
import { AutomationService } from '../automations';
import { ExperienceService } from '../experience';
import { tenantSandboxRoot } from '../tenant-workspace';
import type { MemoryAdminService } from './adapters/memory';
import { createCodeModeTool } from './adapters/chat';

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
  // Code-Mode 工具实例在 server 生命周期内保持单例（handler 引用恒定，满足工具目录规范化校验）；
  // 关闭 codeMode.enabled（默认 false，API 字段 agent.codeModeEnabled）时完全不进入 runTools，模型侧零 Token 注入。
  const codeModeTool = createCodeModeTool({
    listTools: () => [...kernel.plugins.capabilities('tool').map((capability) => capability.tool), ...automationTools],
  });
  const runTools = (): ToolDef[] => {
    const base = [...kernel.plugins.capabilities('tool').map((capability) => capability.tool), ...automationTools];
    return kernel.config.get<boolean>('codeMode.enabled', false) ? [...base, codeModeTool] : base;
  };
  return { automations, experience, ...(memory ? { memory } : {}), runTools };
}
