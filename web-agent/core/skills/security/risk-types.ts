/** 技能静态风险扫描与信任策略类型（纯类型与常量，零外部副作用）。 */

export type RiskSeverity = 'critical' | 'high' | 'medium' | 'low' | 'info';

export const SEVERITY_ORDER: Record<RiskSeverity, number> = {
  info: 0,
  low: 1,
  medium: 2,
  high: 3,
  critical: 4,
};

export const SEVERITY_WEIGHT: Record<RiskSeverity, number> = {
  info: 0,
  low: 2,
  medium: 8,
  high: 22,
  critical: 50,
};

type RiskCategoryName =
  | 'exec'
  | 'network'
  | 'credential'
  | 'obfuscation'
  | 'filesystem'
  | 'prompt-injection'
  | 'manifest'
  | 'dependency'
  | 'symlink';

export interface RiskFinding {
  id: string;
  ruleId: string;
  severity: RiskSeverity;
  category: RiskCategoryName;
  title: string;
  detail: string;
  file: string;
  line: number;
  evidence?: string;
}

export interface DependencyIssue {
  kind: 'skill' | 'binary' | 'env' | 'tool' | 'range';
  name: string;
  expected?: string;
  actual?: string;
  severity: RiskSeverity;
  message: string;
}

export interface SignatureInfo {
  status: 'verified-trusted' | 'verified-untrusted' | 'unsigned' | 'invalid';
  keyId?: string;
  fingerprint?: string;
  reason?: string;
}

export interface SkillRiskReport {
  skillName: string;
  filesScanned: number;
  bytesScanned: number;
  skippedFiles: number;
  treeHash: string;
  score: number;
  maxSeverity: RiskSeverity | 'none';
  findings: RiskFinding[];
  dependencies: DependencyIssue[];
  signature: SignatureInfo;
  scannedAt: number;
  durationMs: number;
}

export type BlockThreshold = RiskSeverity | 'never';
export type SignatureMode = 'off' | 'warn' | 'enforce-trusted';

export interface TrustedPublisher {
  keyId: string;
  label: string;
  publicKeyPem: string;
  fingerprint: string;
  addedAt: number;
}

export interface SkillSecurityPolicy {
  blockThreshold: BlockThreshold;
  ackThreshold: BlockThreshold;
  signatureMode: SignatureMode;
  trustedPublishers: TrustedPublisher[];
  updatedAt: number;
}

export interface GateDecision {
  decision: 'allow' | 'ack-required' | 'block';
  acknowledged: boolean;
  reasons: string[];
  reportScore: number;
  maxSeverity: RiskSeverity | 'none';
}
