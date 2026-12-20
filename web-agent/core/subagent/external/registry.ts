import { JsonlExternalAgentAdapter } from './process-adapter';
import type { ExternalAgentAdapter, ExternalAgentConfig } from './types';

function isConfig(value: unknown): value is ExternalAgentConfig {
  if (!value || typeof value !== 'object') return false;
  const item = value as Record<string, unknown>;
  return typeof item.id === 'string' && item.id.trim().length > 0 && typeof item.command === 'string' && item.command.trim().length > 0;
}

/** 只有显式 enabled=true 的配置才会启用；缺省为空，运行时不自动发现外部 CLI。 */
export function externalAgentsFromConfig(raw: unknown): ExternalAgentAdapter[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const adapters: ExternalAgentAdapter[] = [];
  for (const value of raw) {
    if (!isConfig(value) || value.enabled !== true) continue;
    const id = value.id.trim();
    if (seen.has(id)) continue;
    const args = Array.isArray(value.args) ? value.args.filter((arg): arg is string => typeof arg === 'string') : [];
    seen.add(id);
    adapters.push(new JsonlExternalAgentAdapter({ ...value, id, args }));
  }
  return adapters;
}

export function findExternalAgent(adapters: ExternalAgentAdapter[], id: string): ExternalAgentAdapter | undefined {
  return adapters.find((adapter) => adapter.id === id);
}
