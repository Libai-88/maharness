export type ForgetQueueReason = 'stale' | 'low_confidence' | 'expired';
export type ForgetQueueStatus = 'pending' | 'kept' | 'forgotten';

export interface MemoryForgetItem {
  id: string;
  tenantId: string;
  factId: string;
  factText: string;
  reason: ForgetQueueReason;
  score: number;
  status: ForgetQueueStatus;
  createdAt: number;
  updatedAt: number;
  reviewAt: number;
  forgottenAt?: number;
  keptAt?: number;
}

export interface ForgetQueueListResult {
  items: MemoryForgetItem[];
  total: number;
  stats: { pending: number; kept: number; forgotten: number };
}

export interface ForgetScanOptions {
  staleDays?: number;
  lowConfidence?: number;
  includeExpired?: boolean;
}

export interface ForgetKeepOptions {
  snoozeDays?: number;
}
