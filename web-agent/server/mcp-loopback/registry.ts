import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { LOOPBACK_MAX_DEPTH, type LoopbackTurnBinding, type LoopbackTurnCall, type LoopbackTurnSnapshot } from './types';

interface StoredTurn {
  binding: LoopbackTurnBinding;
  credentialHash?: Buffer;
  expiresAt: number;
  revokedAt?: number;
  revokeReason?: string;
  childRuns: Set<string>;
}

export type LoopbackAuthResult =
  | { ok: true; snapshot: LoopbackTurnSnapshot; call: LoopbackTurnCall }
  | { ok: false; reason: 'unknown' | 'revoked' | 'expired' | 'invalid_credential' };

export type LoopbackRevokeResult = {
  turnRef: string;
  binding: LoopbackTurnBinding;
  readOnly: boolean;
  childRunIds: string[];
};

const DEFAULT_TTL_MS = 60 * 60 * 1000;
const MAX_TURNS = 512;

function hashCredential(credential: string): Buffer {
  return createHash('sha256').update(credential).digest();
}

function isNonEmpty(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

function bindingError(binding: LoopbackTurnBinding): string | undefined {
  if (!isNonEmpty(binding.tenantId) || !isNonEmpty(binding.sessionId) || !isNonEmpty(binding.runId) || !isNonEmpty(binding.workspaceId)) {
    return 'LOOPBACK_BINDING_INCOMPLETE';
  }
  if (!Number.isInteger(binding.depth) || binding.depth < 1 || binding.depth > LOOPBACK_MAX_DEPTH) return 'LOOPBACK_DEPTH_INVALID';
  const ancestors = Array.isArray(binding.ancestors) ? binding.ancestors : [];
  if (ancestors.includes(binding.runId) || ancestors.includes(binding.sessionId)) return 'LOOPBACK_ANCESTRY_CYCLE';
  return undefined;
}

function isReadOnly(binding: LoopbackTurnBinding): boolean {
  return binding.principalRole === 'readonly';
}

function snapshotOf(turnRef: string, stored: StoredTurn): LoopbackTurnSnapshot {
  return {
    turnRef,
    binding: { ...stored.binding, ancestors: [...stored.binding.ancestors] },
    readOnly: isReadOnly(stored.binding),
    expiresAt: stored.expiresAt,
    ...(stored.revokedAt !== undefined ? { revokedAt: stored.revokedAt } : {}),
    ...(stored.revokeReason ? { revokeReason: stored.revokeReason } : {}),
    childRunIds: [...stored.childRuns],
  };
}

/** 进程内 turn 凭据表：只存凭据哈希，只在签发时返回一次明文，不写日志与磁盘。 */
export class LoopbackTurnRegistry {
  private readonly turns = new Map<string, StoredTurn>();
  private readonly ttlMs: number;
  private readonly now: () => number;

  constructor(options: { ttlMs?: number; now?: () => number } = {}) {
    this.ttlMs = options.ttlMs ?? DEFAULT_TTL_MS;
    this.now = options.now ?? (() => Date.now());
  }

  issue(binding: LoopbackTurnBinding): { turnRef: string; credential: string; expiresAt: number } {
    const error = bindingError(binding);
    if (error) throw new Error(error);
    this.prune();
    const turnRef = randomBytes(18).toString('base64url');
    const credential = randomBytes(32).toString('base64url');
    const expiresAt = this.now() + this.ttlMs;
    this.turns.set(turnRef, {
      binding: { ...binding, ancestors: [...binding.ancestors] },
      credentialHash: hashCredential(credential),
      expiresAt,
      childRuns: new Set(),
    });
    return { turnRef, credential, expiresAt };
  }

  authenticate(turnRef: string, credential: string | undefined): LoopbackAuthResult {
    const stored = this.turns.get(turnRef);
    if (!stored) return { ok: false, reason: 'unknown' };
    if (stored.revokedAt !== undefined) return { ok: false, reason: 'revoked' };
    if (stored.expiresAt <= this.now()) return { ok: false, reason: 'expired' };
    const expected = stored.credentialHash;
    if (!credential || !expected || !timingSafeEqual(hashCredential(credential), expected)) {
      return { ok: false, reason: 'invalid_credential' };
    }
    return { ok: true, snapshot: snapshotOf(turnRef, stored), call: this.callFor(turnRef, stored) };
  }

  private callFor(turnRef: string, stored: StoredTurn): LoopbackTurnCall {
    return {
      turnRef,
      binding: { ...stored.binding, ancestors: [...stored.binding.ancestors] },
      readOnly: isReadOnly(stored.binding),
      trackChild: (childRunId) => {
        if (isNonEmpty(childRunId)) stored.childRuns.add(childRunId);
      },
      children: () => [...stored.childRuns],
    };
  }

  /** 撤销单个 turn，返回仍需取消的子任务；撤销后凭据立即失效（tombstone 保留用于审计拒绝原因）。 */
  revoke(turnRef: string, reason: string): LoopbackRevokeResult | undefined {
    const stored = this.turns.get(turnRef);
    if (!stored) return undefined;
    if (stored.revokedAt === undefined) {
      stored.revokedAt = this.now();
      stored.revokeReason = reason;
    }
    stored.credentialHash = undefined;
    return {
      turnRef,
      binding: { ...stored.binding, ancestors: [...stored.binding.ancestors] },
      readOnly: isReadOnly(stored.binding),
      childRunIds: [...stored.childRuns],
    };
  }

  /** 父轮次结束：撤销绑定到该任务（或祖先链包含它）的所有活动 turn。 */
  revokeByRun(runId: string, reason: string): LoopbackRevokeResult[] {
    const revoked: LoopbackRevokeResult[] = [];
    for (const [turnRef, stored] of this.turns) {
      if (stored.revokedAt !== undefined) continue;
      const related = stored.binding.runId === runId || stored.binding.ancestors.includes(runId);
      if (!related) continue;
      const result = this.revoke(turnRef, reason);
      if (result) revoked.push(result);
    }
    return revoked;
  }

  revokeAll(reason: string): LoopbackRevokeResult[] {
    const revoked: LoopbackRevokeResult[] = [];
    for (const turnRef of this.turns.keys()) {
      const result = this.revoke(turnRef, reason);
      if (result) revoked.push(result);
    }
    return revoked;
  }

  snapshot(turnRef: string): LoopbackTurnSnapshot | undefined {
    const stored = this.turns.get(turnRef);
    return stored ? snapshotOf(turnRef, stored) : undefined;
  }

  get size(): number {
    return this.turns.size;
  }

  /** 清理过期/已撤销且无子任务的旧记录，防止长期进程无限增长。 */
  private prune(): void {
    if (this.turns.size < MAX_TURNS) return;
    const now = this.now();
    for (const [turnRef, stored] of this.turns) {
      if (stored.childRuns.size > 0) continue;
      if (stored.revokedAt !== undefined || stored.expiresAt <= now) this.turns.delete(turnRef);
    }
  }
}
