// ui/src/skill-security-api.ts —— 技能供应链安全 API 客户端（静态扫描/签名信任库/策略/安装确认）
import { api } from './http';

export type RiskSeverity = 'critical' | 'high' | 'medium' | 'low' | 'info';
export type BlockThreshold = 'critical' | 'high' | 'medium' | 'low' | 'never';

export interface RiskFinding {
  ruleId: string;
  title: string;
  severity: RiskSeverity;
  file: string;
  line: number;
  evidence: string;
  advice: string;
}

export interface DependencyIssue {
  kind: 'skill' | 'binary' | 'env' | 'tool' | 'range';
  name: string;
  detail: string;
  severity: RiskSeverity;
}

interface SignatureInfo {
  status: 'verified-trusted' | 'verified-untrusted' | 'unsigned' | 'invalid';
  keyId?: string;
  fingerprint?: string;
}

export interface SkillRiskReport {
  skillName: string;
  scannedFiles: number;
  score: number;
  maxSeverity: RiskSeverity | 'none';
  findings: RiskFinding[];
  dependencies: DependencyIssue[];
  signature: SignatureInfo;
  treeHash: string;
}

interface TrustedPublisher {
  keyId: string;
  label: string;
  publicKeyPem: string;
  fingerprint: string;
  addedAt: number;
}

export interface SkillSecurityPolicy {
  blockThreshold: BlockThreshold;
  ackThreshold: Exclude<BlockThreshold, 'critical'>;
  signatureMode: 'off' | 'warn' | 'enforce-trusted';
  trustedPublishers: TrustedPublisher[];
  updatedAt: number;
}

export interface GateDecision {
  decision: 'allow' | 'ack-required' | 'block';
  reasons: string[];
  acknowledged: boolean;
}

interface SkillReviewFailurePayload {
  code: 'SKILL_RISK_ACK_REQUIRED' | 'SKILL_SECURITY_BLOCKED';
  message: string;
  review: { report: SkillRiskReport; decision: GateDecision };
}

/** 从 http.ts 抛出的 (err as { code?, detail? }) 中提取 409/422 安全审查详情。 */
export function extractSkillReview(err: unknown): SkillReviewFailurePayload | null {
  const e = err as { code?: string; detail?: { code?: string; review?: { report?: SkillRiskReport; decision?: GateDecision } } } | null;
  if (e?.code !== 'SKILL_RISK_ACK_REQUIRED' && e?.code !== 'SKILL_SECURITY_BLOCKED') return null;
  const review = e.detail?.review;
  if (!review?.report || !review.decision) return null;
  return {
    code: e.code,
    message: e instanceof Error ? e.message : String(err),
    review: { report: review.report, decision: review.decision },
  };
}

const secPath = (p: string) => `/api/skills/security${p}`;
const post = <T>(p: string, body: unknown) => api<T>(secPath(p), { method: 'POST', body: JSON.stringify(body), timeoutMs: 120_000 });

export const skillSecurityApi = {
  policy: () => api<{ ok: boolean; policy: SkillSecurityPolicy }>(secPath('/policy')),
  savePolicy: (input: Partial<Omit<SkillSecurityPolicy, 'trustedPublishers'>>) =>
    api<{ ok: boolean; policy: SkillSecurityPolicy }>(secPath('/policy'), { method: 'PUT', body: JSON.stringify(input) }),
  addTrustedKey: (input: { label: string; publicKeyPem: string; keyId?: string }) =>
    post<{ ok: boolean; publisher: TrustedPublisher; policy: SkillSecurityPolicy }>('/trusted-keys', input),
  removeTrustedKey: (keyId: string) =>
    api<{ ok: boolean; removed: boolean; policy: SkillSecurityPolicy }>(secPath(`/trusted-keys/${encodeURIComponent(keyId)}`), {
      method: 'DELETE',
      body: '{}',
    }),
  generateKeypair: () => post<{ publicKeyPem: string; privateKeyPem: string; fingerprint: string; keyId: string }>('/keypairs', {}),
  sign: (input: { path: string; privateKeyPem: string; keyId: string }) => post<{ fingerprint: string }>('/sign', input),
  scan: (input: { target: 'installed' | 'market' | 'path'; name?: string; path?: string }) =>
    post<{ report: SkillRiskReport; decision: GateDecision }>('/scan', input),
  previewOnline: (id: string) => post<{ report: SkillRiskReport; decision: GateDecision }>('/preview-online', { id }),
};

/** 四个安装入口在拦截后的统一重试通道（带 acknowledgeRisk 显式确认位）。 */
export const skillInstallApi = {
  installLocalMarket: (name: string, acknowledgeRisk = false) =>
    api<{ ok: boolean }>('/api/skills/install', { method: 'POST', body: JSON.stringify({ name, acknowledgeRisk }) }),
  importFolder: (path: string, acknowledgeRisk = false) =>
    api<{ ok: boolean; name: string }>('/api/skills/import', {
      method: 'POST',
      body: JSON.stringify({ path, acknowledgeRisk }),
      timeoutMs: 120_000,
    }),
  installOnlineMarket: (id: string, acknowledgeRisk = false) =>
    api<{ ok: boolean; name: string }>('/api/skills/market/install', {
      method: 'POST',
      body: JSON.stringify({ id, acknowledgeRisk }),
      timeoutMs: 120_000,
    }),
  syncLock: () =>
    api<{ results: { name: string; ok: boolean; installed: boolean; error?: string; code?: string }[] }>('/api/skills/sync', {
      method: 'POST',
      body: '{}',
    }),
};
