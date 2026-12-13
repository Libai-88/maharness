import { api } from './api';

export interface RunFileTurn {
  turn: number;
  startedAt: number;
  endedAt?: number;
  files: number;
  changedFiles: number;
  complete: boolean;
  restorable: boolean;
  reason?: string;
}

export interface RunFileTurns {
  enabled: boolean;
  reason?: string;
  lastError?: string;
  lastErrorAt?: number;
  retentionTurns?: number;
  turns: RunFileTurn[];
}

export interface RunFileRewind {
  ok: boolean;
  dryRun: boolean;
  restored?: number;
  deleted?: number;
  merged?: number;
  plan: {
    runId: string;
    turn: number;
    baselineTurn: number;
    changes: {
      path: string;
      action: 'restore' | 'delete';
      mode?: 'replace' | 'merge';
      before?: { path: string; size: number; hash: string };
    }[];
    conflicts: { path: string; reason: string }[];
    skipped: { path: string; reason: string }[];
    complete: boolean;
  };
}

export const runFilesApi = {
  turns: (id: string) => api<RunFileTurns>(`/api/v2/runs/${id}/file-turns`),
  rewind: (id: string, turn: number, dryRun = true) =>
    api<RunFileRewind>(`/api/v2/runs/${id}/file-rewind`, {
      method: 'POST',
      body: JSON.stringify({ turn, dryRun }),
    }),
};
