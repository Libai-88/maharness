import type { MemoryFact, MemorySource } from './schema';

export type MemoryFactStatus = 'active' | 'expired' | 'revoked';
export type MemoryFactFilter = 'all' | MemoryFactStatus | 'pinned';

export interface MemoryFactView extends MemoryFact {
  status: MemoryFactStatus;
}

export interface MemoryBlockView {
  name: string;
  content: string;
  ts: number;
}

export interface MemoryLimits {
  factsPerTenant: number;
  blocksPerTenant: number;
  factTextMax: number;
  blockNameMax: number;
  blockContentMax: number;
}

export interface MemoryStats {
  total: number;
  active: number;
  pinned: number;
  expired: number;
  revoked: number;
  blocks: number;
  limits: MemoryLimits;
}

export interface MemoryListQuery {
  q?: string;
  filter?: MemoryFactFilter;
  limit?: number;
  offset?: number;
}

export interface MemoryListResult {
  facts: MemoryFactView[];
  total: number;
  stats: MemoryStats;
}

export interface MemoryFactCreateInput {
  text: string;
  source?: MemorySource;
  confidence?: number;
  expiresAt?: number;
  pinned?: boolean;
  conflictsWith?: string[];
}

export interface MemoryFactPatch {
  text?: string;
  confidence?: number;
  expiresAt?: number | null;
  pinned?: boolean;
  conflictsWith?: string[];
  restore?: boolean;
}

export interface MemoryCleanupMode {
  mode?: 'expired' | 'revoked' | 'both';
}

export interface ParsedFactPatch {
  hasChange: boolean;
  text?: string;
  confidence?: number;
  expiresAt?: number | null;
  pinned?: boolean;
  restore?: boolean;
  conflictsWith?: string[];
  vector?: number[];
}
