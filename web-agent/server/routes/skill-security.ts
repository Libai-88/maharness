/**
 * 技能供应链安全 API：策略管理、受信公钥库、Ed25519 密钥对与目录签名、只读预检扫描。
 * 权限边界：所有写/签名端点由 /api/skills 的 mutating admin 守卫统一保护；本文件只写审计摘要。
 */
import { randomBytes } from 'node:crypto';
import type { Express, Response } from 'express';
import { existsSync, lstatSync, realpathSync } from 'node:fs';
import { generateKeyPairSync } from 'node:crypto';
import { isAbsolute, join } from 'node:path';
import type { RouteDeps } from './shared';
import {
  addTrustedPublisher,
  loadSkillSecurityPolicy,
  publicKeyFingerprint,
  removeTrustedPublisher,
  signSkillDirectory,
  updateSkillSecurityPolicy,
} from '../host/adapters/skills';
import { downloadMarketSkillArchive, SkillMarketError } from '../skills-market';
import { withTempSkillPreview, runSkillSecurityScan } from '../skills-install-review';
import { auditSecurityAction } from '../http/audit-actions';

function safeName(raw: unknown): string {
  return String(raw ?? '')
    .trim()
    .replace(/[^\w.-]/g, '');
}

function sendError(res: Response, error: unknown): void {
  const code = (error as { code?: string })?.code;
  const status =
    error instanceof SkillMarketError ? error.status : code === 'INVALID_TRUSTED_KEY' || code === 'INVALID_SKILL_POLICY' ? 400 : 500;
  res.status(status).json({ error: error instanceof Error ? error.message : String(error), code });
}

function resolveScanDir(
  kernel: { rootDir: string; paths: { data: string } },
  body: Record<string, unknown>,
): { dir: string; skillName: string } {
  const target = String(body.target ?? '');
  if (target === 'installed') {
    const name = safeName(body.name);
    if (!name) throw Object.assign(new Error('缺少合法技能名'), { code: 'INVALID_TARGET' });
    return { dir: join(kernel.paths.data, 'skills', name), skillName: name };
  }
  if (target === 'market') {
    const name = safeName(body.name);
    if (!name) throw Object.assign(new Error('缺少合法市场技能名'), { code: 'INVALID_TARGET' });
    return { dir: join(kernel.rootDir, 'market', name), skillName: name };
  }
  if (target === 'path') {
    if (process.env.MAHARNESS_MODE === 'remote') throw Object.assign(new Error('远程模式下禁止按路径扫描'), { code: 'FORBIDDEN' });
    const raw = typeof body.path === 'string' ? body.path.trim() : '';
    if (!isAbsolute(raw) || !existsSync(raw) || !lstatSync(raw).isDirectory()) {
      throw Object.assign(new Error('请提供存在的本机目录绝对路径'), { code: 'INVALID_TARGET' });
    }
    const real = realpathSync(raw);
    return { dir: real, skillName: safeName(body.name) || '' };
  }
  throw Object.assign(new Error('target 必须是 installed / market / path'), { code: 'INVALID_TARGET' });
}

export function registerSkillSecurityRoutes(app: Express, deps: RouteDeps): void {
  registerSkillPolicyRoutes(app, deps);
  registerSkillKeypairRoutes(app, deps);
  registerSkillScanRoutes(app, deps);
}

function registerSkillPolicyRoutes(app: Express, deps: RouteDeps): void {
  const { kernel, store } = deps;
  const dataDir = kernel.paths.data;
  const audit = (capability: string, object: string, reason?: string) => auditSecurityAction(store, { capability, object, reason });

  app.get('/api/skills/security/policy', (_req, res) => {
    res.json({ ok: true, policy: loadSkillSecurityPolicy(dataDir) });
  });

  app.put('/api/skills/security/policy', (req, res) => {
    try {
      const policy = updateSkillSecurityPolicy(dataDir, req.body);
      audit(
        'skill.security.policy.update',
        'skill-security-policy',
        `block=${policy.blockThreshold}, ack=${policy.ackThreshold}, sig=${policy.signatureMode}`,
      );
      res.json({ ok: true, policy });
    } catch (error) {
      sendError(res, error);
    }
  });

  app.post('/api/skills/security/trusted-keys', (req, res) => {
    try {
      const publisher = addTrustedPublisher(dataDir, req.body);
      audit('skill.security.trusted_key.add', publisher.keyId, publisher.fingerprint);
      res.status(201).json({ ok: true, publisher });
    } catch (error) {
      sendError(res, error);
    }
  });

  app.delete('/api/skills/security/trusted-keys/:keyId', (req, res) => {
    const keyId = String(req.params.keyId ?? '');
    const removed = removeTrustedPublisher(dataDir, keyId);
    if (removed) audit('skill.security.trusted_key.remove', keyId, 'removed');
    res.json({ ok: true, removed });
  });
}

function registerSkillKeypairRoutes(app: Express, deps: RouteDeps): void {
  const { store } = deps;
  const audit = (capability: string, object: string, reason?: string) => auditSecurityAction(store, { capability, object, reason });

  app.post('/api/skills/security/keypairs', (_req, res) => {
    const pair = generateKeyPairSync('ed25519');
    const publicKeyPem = pair.publicKey.export({ type: 'spki', format: 'pem' }).toString();
    const privateKeyPem = pair.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
    const fingerprint = publicKeyFingerprint(publicKeyPem);
    audit('skill.security.keypair.generate', fingerprint, 'Ed25519 密钥对已生成（私钥不落地）');
    res.json({
      ok: true,
      publicKeyPem,
      privateKeyPem,
      fingerprint,
      keyId: `key-${randomBytes(4).toString('hex')}`,
      note: '私钥仅此一次返回且服务端不保存，请立即妥善保管；把公钥添加到受信公钥库后可用于验签。',
    });
  });

  app.post('/api/skills/security/sign', (req, res) => {
    try {
      if (process.env.MAHARNESS_MODE === 'remote') throw Object.assign(new Error('远程模式下禁止签名'), { code: 'FORBIDDEN' });
      const dir = typeof req.body?.path === 'string' ? req.body.path.trim() : '';
      if (!isAbsolute(dir) || !existsSync(join(dir, 'SKILL.md')))
        throw Object.assign(new Error('目录必须是含 SKILL.md 的绝对路径'), { code: 'INVALID_TARGET' });
      const real = realpathSync(dir);
      const keyId = typeof req.body?.keyId === 'string' ? req.body.keyId.trim() : '';
      const privateKeyPem = typeof req.body?.privateKeyPem === 'string' ? req.body.privateKeyPem : '';
      const payload = signSkillDirectory(real, privateKeyPem, keyId);
      audit('skill.security.directory.sign', real, `keyId=${keyId}, treeHash=${payload.treeHash.slice(0, 16)}`);
      res.json({ ok: true, keyId: payload.keyId, treeHash: payload.treeHash });
    } catch (error) {
      sendError(res, error);
    }
  });
}

function registerSkillScanRoutes(app: Express, deps: RouteDeps): void {
  const { kernel } = deps;
  const dataDir = kernel.paths.data;

  app.post('/api/skills/security/scan', (req, res) => {
    try {
      const body = (req.body ?? {}) as Record<string, unknown>;
      const { dir, skillName } = resolveScanDir(kernel, body);
      if (!existsSync(join(dir, 'SKILL.md')))
        return res.status(404).json({ error: `目标目录不存在 SKILL.md: ${dir}`, code: 'SKILL_NOT_FOUND' });
      res.json({ ok: true, ...runSkillSecurityScan({ dir, skillName: skillName || undefined, dataDir, kernel }) });
    } catch (error) {
      sendError(res, error);
    }
  });

  app.post('/api/skills/security/preview-online', async (req, res) => {
    const id = typeof req.body?.id === 'string' ? req.body.id.trim() : '';
    try {
      const archive = await downloadMarketSkillArchive(id);
      const totalBytes = Array.from(archive.contents.values()).reduce((sum, b) => sum + b.length, 0);
      const { report, decision } = withTempSkillPreview(archive.contents, archive.name, dataDir, (staging) =>
        runSkillSecurityScan({ dir: staging, skillName: archive.name, dataDir, kernel }),
      );
      res.json({ ok: true, id: archive.id, archiveBytes: totalBytes, report, decision });
    } catch (error) {
      sendError(res, error);
    }
  });
}
