// core/subagent/external/local-engine-runtime.ts —— 本地引擎清单与实例复用。
// 配置变化时只为变化的引擎重建适配器，未变化的实例保留调度状态与最近会话。
import type { JsonlExternalAgentAdapter } from './process-adapter';
import { createExternalAgentAdapter, normalizeExternalAgentConfigs, type NormalizedExternalAgentConfig } from './registry';
import type { EngineProbeResult, EngineRuntimeStatus } from './types';

export interface LocalEngineDescription extends NormalizedExternalAgentConfig {
  status?: EngineRuntimeStatus;
}

export interface LocalEngineRuntimeSnapshot {
  engines: LocalEngineDescription[];
  errors: string[];
  enabled: number;
  writable: number;
}

export class LocalEngineRuntime {
  private configs: NormalizedExternalAgentConfig[] = [];
  private errors: string[] = [];
  private readonly instances = new Map<string, { signature: string; adapter: JsonlExternalAgentAdapter }>();

  applyConfig(raw: unknown): LocalEngineRuntimeSnapshot {
    const normalized = normalizeExternalAgentConfigs(raw);
    this.configs = normalized.configs;
    this.errors = normalized.errors;
    const active = new Set<string>();
    for (const config of this.configs) {
      if (!config.enabled) continue;
      active.add(config.id);
      const signature = JSON.stringify(config);
      const existing = this.instances.get(config.id);
      if (existing && existing.signature === signature) continue;
      this.instances.set(config.id, { signature, adapter: createExternalAgentAdapter(config) });
    }
    for (const id of [...this.instances.keys()]) {
      if (!active.has(id)) this.instances.delete(id);
    }
    return this.snapshot();
  }

  adapters(): JsonlExternalAgentAdapter[] {
    const result: JsonlExternalAgentAdapter[] = [];
    for (const config of this.configs) {
      if (!config.enabled) continue;
      const instance = this.instances.get(config.id);
      if (instance) result.push(instance.adapter);
    }
    return result;
  }

  snapshot(): LocalEngineRuntimeSnapshot {
    const engines = this.configs.map((config) => {
      const status = this.instances.get(config.id)?.adapter.status();
      return status ? { ...config, status } : { ...config };
    });
    return {
      engines,
      errors: [...this.errors],
      enabled: engines.filter((engine) => engine.enabled).length,
      writable: engines.filter((engine) => engine.enabled && engine.allowWrite).length,
    };
  }

  /** 探测命令可用性；禁用中的引擎也可先测再启用。 */
  async probe(id: string): Promise<EngineProbeResult> {
    const config = this.configs.find((item) => item.id === id);
    if (!config) {
      return {
        ok: false,
        engineId: id,
        command: '',
        error: '未找到本地引擎配置',
        durationMs: 0,
        checkedAt: Date.now(),
      };
    }
    const existing = this.instances.get(id)?.adapter;
    if (existing) return existing.probe();
    return createExternalAgentAdapter(config).probe();
  }
}
