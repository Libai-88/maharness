import type { MemorySource } from './schema';

export type MemoryImportFormat = 'maharness' | 'mem0';
export type MemoryImportStrategy = 'merge' | 'overwrite' | 'skip';
export type MemoryImportAction = 'add' | 'skip' | 'replace' | 'merge_into_existing' | 'add_as_copy';

export interface MemoryExportFact {
  id: string;
  text: string;
  ts: number;
  source: MemorySource;
  confidence: number;
  expiresAt?: number;
  revokedAt?: number;
  conflictsWith: string[];
  pinned: boolean;
}

export interface MemoryExportBlock {
  name: string;
  content: string;
  ts: number;
}

export interface MemoryExportPayload {
  format: 'maharness.memory.bundle';
  version: 1;
  exportedAt: number;
  facts: MemoryExportFact[];
  blocks: MemoryExportBlock[];
}

export interface MemoryExportBundle extends MemoryExportPayload {
  integrity: { algorithm: 'sha256'; digest: string };
}

export interface ParsedMemoryBundle {
  format: MemoryImportFormat;
  version: number;
  exportedAt: number;
  facts: MemoryExportFact[];
  blocks: MemoryExportBlock[];
  warnings: string[];
}
