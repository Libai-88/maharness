import type { Material } from './material-api';
import type { HarnessProfile, AgentMode } from './harness-profile';
import type { RuleDescriptor, RunStatus } from './run-api';

export interface RunInfo {
  reworkOfRunId?: string;
  supplements?: { queued: number; delivered: number };
  materials?: Material[];
  id: string;
  sessionId: string;
  parentId?: string;
  objective: string;
  status: RunStatus;
  providerId: string;
  model: string;
  harnessProfile?: HarnessProfile;
  agentMode?: AgentMode;
  modeVersion?: number;
  modeSnapshot?: {
    id: AgentMode;
    surface: { profile: 'minimal' | 'standard' };
    access: { approval: 'guarded' | 'unrestricted'; permissionProfile: 'standard' | 'developer' };
    budget: { maxTurns: number };
  };
  fullAccessAudit?: { acceptedAt: number; noticeVersion: string; actor?: string; workspace: string; planOverridden: boolean };
  maxTurns?: number;
  toolNames?: string[];
  cost: number;
  tokensIn: number;
  tokensOut: number;
  tokensCached?: number;
  tokensCacheMiss?: number;
  cacheWriteTokens?: number;
  cacheFeedback?: { reported: number; absent: number };
  cacheGrossSaved?: number;
  cacheNetSaved?: number;
  cacheWritePremium?: number;
  budgetPolicy?: 'advisory' | 'enforce';
  billingNotice?: string;
  billingAcknowledgedAt?: number;
  usageStatus?: 'reported' | 'estimated' | 'unknown';
  eventCursor?: number;
  budgetUsd?: number;
  deadlineAt?: number;
  answer?: string;
  error?: string;
  verification?: unknown;
  createdAt: number;
  updatedAt: number;
  prunedAt?: number;
  problem?: { code: string; stage: string; hint: string };
  authorization: {
    workspace: string;
    profile: 'standard' | 'developer';
    approval?: 'guarded' | 'unrestricted';
    readOnly: boolean;
    revision: number;
  };
  capabilityResolution?: {
    selected: string[];
    tools: string[];
    reason: string;
    conflicts: {
      capabilityId: string;
      shadowedBy: string;
      reason?: string;
      candidates?: { pluginId: string; priority: number; version?: string }[];
    }[];
  };
  ruleResolution?: {
    schemaVersion: 1;
    applied: RuleDescriptor[];
    ignored: RuleDescriptor[];
    conflicts: { left: string; right: string; reason: string; winner: string }[];
  };
  origin?: { kind: 'item'; itemId: string; revision: number } | { kind: 'automation'; automationId: string; occurrenceId: string };
}
