/**
 * 技能安全策略与受信发布者公钥库（本地 JSON 持久化，原子写入；对标 Sigstore policy-controller）。
 */
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { createPublicKey } from 'node:crypto';
import { dirname, join } from 'node:path';
import { normalizePem, publicKeyFingerprint } from './signature';
import {
  type BlockThreshold,
  type GateDecision,
  SEVERITY_ORDER,
  type RiskSeverity,
  type SignatureMode,
  type SkillRiskReport,
  type SkillSecurityPolicy,
  type TrustedPublisher,
} from './risk-types';

const POLICY_FILE = 'skill-security-policy.json';
const BLOCK_VALUES: readonly BlockThreshold[] = ['critical', 'high', 'medium', 'low', 'never'];
const ACK_VALUES: readonly BlockThreshold[] = ['high', 'medium', 'low', 'never'];
const SIGN_MODES: readonly SignatureMode[] = ['off', 'warn', 'enforce-trusted'];

export function defaultSkillSecurityPolicy(): SkillSecurityPolicy {
  return {
    blockThreshold: 'critical',
    ackThreshold: 'high',
    signatureMode: 'warn',
    trustedPublishers: [],
    updatedAt: Date.now(),
  };
}

function isOneOf<T extends string>(value: unknown, list: readonly T[]): value is T {
  return typeof value === 'string' && (list as readonly string[]).includes(value);
}

function normalizePublisher(raw: unknown): TrustedPublisher | null {
  if (!raw || typeof raw !== 'object') return null;
  const p = raw as Partial<TrustedPublisher>;
  if (!p.publicKeyPem || typeof p.publicKeyPem !== 'string' || typeof p.keyId !== 'string') return null;
  try {
    const fingerprint = publicKeyFingerprint(p.publicKeyPem);
    return {
      keyId: p.keyId,
      label: typeof p.label === 'string' && p.label ? p.label : p.keyId,
      publicKeyPem: normalizePem(p.publicKeyPem),
      fingerprint,
      addedAt: typeof p.addedAt === 'number' ? p.addedAt : Date.now(),
    };
  } catch {
    return null;
  }
}

function sanitizePolicy(raw: unknown): SkillSecurityPolicy {
  const base = defaultSkillSecurityPolicy();
  if (!raw || typeof raw !== 'object') return base;
  const r = raw as Partial<SkillSecurityPolicy>;
  const publishers = Array.isArray(r.trustedPublishers)
    ? r.trustedPublishers
        .map(normalizePublisher)
        .filter((p): p is TrustedPublisher => p !== null)
        .slice(0, 100)
    : [];
  return {
    blockThreshold: isOneOf(r.blockThreshold, BLOCK_VALUES) ? r.blockThreshold : base.blockThreshold,
    ackThreshold: isOneOf(r.ackThreshold, ACK_VALUES) ? r.ackThreshold : base.ackThreshold,
    signatureMode: isOneOf(r.signatureMode, SIGN_MODES) ? r.signatureMode : base.signatureMode,
    trustedPublishers: publishers,
    updatedAt: typeof r.updatedAt === 'number' ? r.updatedAt : base.updatedAt,
  };
}

function policyPath(dataDir: string): string {
  return join(dataDir, POLICY_FILE);
}

export function loadSkillSecurityPolicy(dataDir: string): SkillSecurityPolicy {
  try {
    const file = policyPath(dataDir);
    if (!existsSync(file)) return defaultSkillSecurityPolicy();
    return sanitizePolicy(JSON.parse(readFileSync(file, 'utf8')));
  } catch {
    return defaultSkillSecurityPolicy();
  }
}

export function saveSkillSecurityPolicy(dataDir: string, policy: SkillSecurityPolicy): SkillSecurityPolicy {
  const clean = sanitizePolicy({ ...policy, updatedAt: Date.now() });
  clean.updatedAt = Date.now();
  mkdirSync(dirname(policyPath(dataDir)), { recursive: true });
  const tmp = `${policyPath(dataDir)}.${process.pid}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(clean, null, 2)}\n`, 'utf8');
  renameSync(tmp, policyPath(dataDir));
  return clean;
}

export function updateSkillSecurityPolicy(dataDir: string, patch: unknown): SkillSecurityPolicy {
  const body = (patch ?? {}) as Record<string, unknown>;
  if (body.blockThreshold !== undefined && !isOneOf(body.blockThreshold, BLOCK_VALUES)) {
    throw Object.assign(new Error('blockThreshold 必须是 critical/high/medium/low/never'), { code: 'INVALID_SKILL_POLICY' });
  }
  if (body.ackThreshold !== undefined && !isOneOf(body.ackThreshold, ACK_VALUES)) {
    throw Object.assign(new Error('ackThreshold 必须是 high/medium/low/never'), { code: 'INVALID_SKILL_POLICY' });
  }
  if (body.signatureMode !== undefined && !isOneOf(body.signatureMode, SIGN_MODES)) {
    throw Object.assign(new Error('signatureMode 必须是 off/warn/enforce-trusted'), { code: 'INVALID_SKILL_POLICY' });
  }
  const current = loadSkillSecurityPolicy(dataDir);
  return saveSkillSecurityPolicy(dataDir, {
    ...current,
    ...(body.blockThreshold !== undefined ? { blockThreshold: body.blockThreshold as BlockThreshold } : {}),
    ...(body.ackThreshold !== undefined ? { ackThreshold: body.ackThreshold as BlockThreshold } : {}),
    ...(body.signatureMode !== undefined ? { signatureMode: body.signatureMode as SignatureMode } : {}),
  });
}

export function addTrustedPublisher(dataDir: string, input: unknown): TrustedPublisher {
  const body = (input ?? {}) as Record<string, unknown>;
  const label = typeof body.label === 'string' ? body.label.trim().slice(0, 80) : '';
  const keyIdInput = typeof body.keyId === 'string' ? body.keyId.trim() : '';
  const keyId = keyIdInput || label;
  const publicKeyPem = typeof body.publicKeyPem === 'string' ? body.publicKeyPem.trim() : '';
  if (!label || !keyId) throw Object.assign(new Error('缺少 label 或 keyId'), { code: 'INVALID_TRUSTED_KEY' });
  if (!/^[A-Za-z0-9._-]{1,64}$/.test(keyId)) {
    throw Object.assign(new Error('keyId 仅支持 1–64 位字母、数字、点、下划线、连字符'), { code: 'INVALID_TRUSTED_KEY' });
  }
  if (!publicKeyPem || publicKeyPem.length > 8192) {
    throw Object.assign(new Error('请提供有效的 PEM 公钥（不超过 8KB）'), { code: 'INVALID_TRUSTED_KEY' });
  }
  let fingerprint: string;
  let normalized: string;
  try {
    const key = createPublicKey(normalizePem(publicKeyPem));
    normalized = `${key.export({ type: 'spki', format: 'pem' }).toString().trim()}\n`;
    fingerprint = publicKeyFingerprint(normalized);
  } catch {
    throw Object.assign(new Error('公钥 PEM 无法解析或不是受支持的 Ed25519 密钥'), { code: 'INVALID_TRUSTED_KEY' });
  }
  const current = loadSkillSecurityPolicy(dataDir);
  const entry: TrustedPublisher = { keyId, label, publicKeyPem: normalized, fingerprint, addedAt: Date.now() };
  const rest = current.trustedPublishers.filter((p) => p.keyId !== keyId && p.fingerprint !== fingerprint);
  saveSkillSecurityPolicy(dataDir, { ...current, trustedPublishers: [entry, ...rest].slice(0, 100) });
  return entry;
}

export function removeTrustedPublisher(dataDir: string, keyIdOrFingerprint: string): boolean {
  const current = loadSkillSecurityPolicy(dataDir);
  const next = current.trustedPublishers.filter((p) => p.keyId !== keyIdOrFingerprint && p.fingerprint !== keyIdOrFingerprint);
  if (next.length === current.trustedPublishers.length) return false;
  saveSkillSecurityPolicy(dataDir, { ...current, trustedPublishers: next });
  return true;
}

function evaluateSignatureGate(policy: SkillSecurityPolicy, report: SkillRiskReport): string[] {
  if (policy.signatureMode === 'off') return [];
  if (report.signature.status === 'invalid') return [report.signature.reason ?? '签名无效或与文件内容不符'];
  if (policy.signatureMode === 'enforce-trusted' && report.signature.status !== 'verified-trusted') {
    return [report.signature.reason ?? '签名策略要求受信公钥签名的技能包'];
  }
  return [];
}

/** 评估安装门禁：签名篡改与签名策略优先于普通静态风险；ack 需要用户显式确认。 */
export function evaluateInstallGate(policy: SkillSecurityPolicy, report: SkillRiskReport, acknowledgeRisk = false): GateDecision {
  const base = { reportScore: report.score, maxSeverity: report.maxSeverity };
  const sigReasons = evaluateSignatureGate(policy, report);
  if (sigReasons.length > 0) return { ...base, decision: 'block', acknowledged: false, reasons: sigReasons };
  const maxOrder = report.maxSeverity === 'none' ? -1 : SEVERITY_ORDER[report.maxSeverity];
  const blockOrder = policy.blockThreshold === 'never' ? Number.POSITIVE_INFINITY : SEVERITY_ORDER[policy.blockThreshold as RiskSeverity];
  const ackOrder = policy.ackThreshold === 'never' ? Number.POSITIVE_INFINITY : SEVERITY_ORDER[policy.ackThreshold as RiskSeverity];
  if (maxOrder >= blockOrder) {
    return {
      ...base,
      decision: 'block',
      acknowledged: false,
      reasons: [`存在达到阻断级别（${policy.blockThreshold}）的安全发现，安装已拒绝`],
    };
  }
  if (maxOrder >= ackOrder) {
    return acknowledgeRisk
      ? { ...base, decision: 'allow', acknowledged: true, reasons: ['用户已查看并确认接受当前风险发现'] }
      : {
          ...base,
          decision: 'ack-required',
          acknowledged: false,
          reasons: [`发现 ${policy.ackThreshold} 级及以上风险项，需要用户在安装前确认`],
        };
  }
  const reasons = report.signature.status === 'unsigned' && policy.signatureMode === 'warn' ? ['技能未附带签名（warn 模式放行）'] : [];
  return { ...base, decision: 'allow', acknowledged: false, reasons };
}
