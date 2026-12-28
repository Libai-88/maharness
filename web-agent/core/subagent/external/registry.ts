// core/subagent/external/registry.ts —— 本地外部引擎配置归一化与实例工厂。
import { clampEngineInt } from './local-engine-utils';
import { JsonlExternalAgentAdapter } from './process-adapter';
import type { ExternalAgentAdapter } from './types';

export interface NormalizedExternalAgentConfig {
  id: string;
  displayName: string;
  enabled: boolean;
  allowWrite: boolean;
  command: string;
  args: string[];
  timeoutMs: number;
  maxConcurrency: number;
  minIntervalMs: number;
  rateLimitCooldownMs: number;
  maxQueue: number;
  sessionResume: boolean;
  maxRetries: number;
  maxCostUsd: number;
}

export interface NormalizedEngineConfigs {
  configs: NormalizedExternalAgentConfig[];
  errors: string[];
}

const ENGINE_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

function clampCost(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) return 0;
  return Math.min(1000, Math.round(value * 10000) / 10000);
}

function normalizeArgs(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((arg): arg is string => typeof arg === 'string' && !arg.includes('\0')).slice(0, 64);
}

/** 防御性归一化：坏项跳过并给出可读错误，合法项补齐默认值；不执行任何命令。 */
export function normalizeExternalAgentConfigs(raw: unknown): NormalizedEngineConfigs {
  if (raw === undefined || raw === null) return { configs: [], errors: [] };
  if (!Array.isArray(raw)) return { configs: [], errors: ['externalAgents 必须是数组'] };
  const configs: NormalizedExternalAgentConfig[] = [];
  const errors: string[] = [];
  const seen = new Set<string>();
  raw.forEach((value, index) => {
    const position = `第 ${index + 1} 项`;
    if (!value || typeof value !== 'object') {
      errors.push(`${position}不是对象，已忽略`);
      return;
    }
    const item = value as Record<string, unknown>;
    const id = typeof item.id === 'string' ? item.id.trim() : '';
    if (!id || id.length > 64 || !ENGINE_ID_PATTERN.test(id)) {
      errors.push(`${position}的 id 不合法，已忽略`);
      return;
    }
    if (seen.has(id)) {
      errors.push(`重复的引擎 id：${id}，已忽略`);
      return;
    }
    const command = typeof item.command === 'string' ? item.command.trim() : '';
    if (!command || command.length > 512 || /[\r\n\0]/.test(command)) {
      errors.push(`引擎 ${id} 的 command 不合法，已忽略`);
      return;
    }
    const rawName = typeof item.displayName === 'string' ? item.displayName.trim() : '';
    seen.add(id);
    configs.push({
      id,
      displayName: (rawName || id).slice(0, 80),
      enabled: item.enabled === true,
      allowWrite: item.allowWrite === true,
      command,
      args: normalizeArgs(item.args),
      timeoutMs: clampEngineInt(item.timeoutMs, 120_000, 1_000, 600_000),
      maxConcurrency: clampEngineInt(item.maxConcurrency, 2, 1, 8),
      minIntervalMs: clampEngineInt(item.minIntervalMs, 500, 0, 60_000),
      rateLimitCooldownMs: clampEngineInt(item.rateLimitCooldownMs, 60_000, 0, 600_000),
      maxQueue: clampEngineInt(item.maxQueue, 8, 0, 64),
      sessionResume: item.sessionResume === true,
      maxRetries: clampEngineInt(item.maxRetries, 0, 0, 3),
      maxCostUsd: clampCost(item.maxCostUsd),
    });
  });
  return { configs, errors };
}

export function createExternalAgentAdapter(config: NormalizedExternalAgentConfig): JsonlExternalAgentAdapter {
  return new JsonlExternalAgentAdapter(config);
}

/** 只有显式 enabled=true 的配置才会启用；缺省为空，运行时不自动发现外部 CLI。 */
export function externalAgentsFromConfig(raw: unknown): ExternalAgentAdapter[] {
  return normalizeExternalAgentConfigs(raw)
    .configs.filter((config) => config.enabled)
    .map((config) => createExternalAgentAdapter(config));
}

export function findExternalAgent(adapters: ExternalAgentAdapter[], id: string): ExternalAgentAdapter | undefined {
  return adapters.find((adapter) => adapter.id === id);
}
