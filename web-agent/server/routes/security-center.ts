// server/routes/security-center.ts —— 统一权限与审计中心：快照、密钥保管库轮换/吊销（均需 admin）。
import type { Express, Response } from 'express';
import type { RouteDeps } from './shared';
import { tenantIdOf } from './shared';
import { auditSecurityAction } from '../http/audit-actions';
import { VaultCorruptError, VaultEntryNotFoundError, VaultUnavailableError, type VaultEntryView } from '../cards/secret-vault';
import { buildCenterSnapshot, providerCredentialInventory, vaultInventory } from '../security-center/snapshot';
import { policyPosture } from './rules-support';

const REF_RE = /^[A-Za-z0-9._/-]{1,80}$/;

function validRef(raw: unknown): string | null {
  const ref = typeof raw === 'string' ? raw.trim() : '';
  if (!ref || !REF_RE.test(ref) || ref.includes('..')) return null;
  return ref;
}

function secretFailure(res: Response, error: unknown): Response {
  if (error instanceof VaultUnavailableError) return res.status(503).json({ error: error.message, code: error.code });
  if (error instanceof VaultEntryNotFoundError) return res.status(404).json({ error: error.message, code: error.code });
  if (error instanceof VaultCorruptError) return res.status(500).json({ error: error.message, code: error.code });
  return res.status(500).json({ error: error instanceof Error ? error.message : '密钥保管库操作失败' });
}

function rotateSecret(deps: RouteDeps, req: { params: Record<string, string>; body?: unknown }, res: Response): Response {
  const ref = validRef(req.params.ref);
  if (!ref) return res.status(400).json({ error: '密钥引用格式不合法（仅字母数字 . _ / -，≤80 字符）' });
  const body = (req.body ?? {}) as { value?: unknown };
  const value = typeof body.value === 'string' ? body.value.trim() : '';
  if (!value) return res.status(400).json({ error: '新密钥值不能为空' });
  if (value.length > 8192) return res.status(400).json({ error: '密钥过长（≤8192 字符）' });
  const vault = deps.cards?.getVault();
  if (!vault) return res.status(503).json({ error: '密钥保管库服务尚未就绪' });
  try {
    const entry: VaultEntryView = vault.rotate(tenantIdOf(req), ref, value);
    auditSecurityAction(deps.store, {
      capability: 'secret.rotate',
      object: `vault:${ref}`,
      reason: `${entry.masked} · v${entry.version} · 累计轮换 ${entry.rotationCount} 次`,
    });
    return res.json({ ok: true, entry });
  } catch (error) {
    return secretFailure(res, error);
  }
}

function revokeSecret(deps: RouteDeps, req: { params: Record<string, string> }, res: Response): Response {
  const ref = validRef(req.params.ref);
  if (!ref) return res.status(400).json({ error: '密钥引用格式不合法（仅字母数字 . _ / -，≤80 字符）' });
  const vault = deps.cards?.getVault();
  if (!vault) return res.status(503).json({ error: '密钥保管库服务尚未就绪' });
  try {
    const tenantId = tenantIdOf(req);
    const existing = vault.describe(tenantId, ref);
    if (!existing || !vault.remove(tenantId, ref)) return res.status(404).json({ error: `保管库中不存在密钥引用：${ref}` });
    auditSecurityAction(deps.store, {
      capability: 'secret.revoke',
      object: `vault:${ref}`,
      reason: `${existing.masked} · v${existing.version}`,
    });
    return res.json({ ok: true });
  } catch (error) {
    return secretFailure(res, error);
  }
}

export function registerSecurityCenterRoutes(app: Express, deps: RouteDeps): void {
  app.get('/api/security/center', (req, res) => {
    const tenantId = tenantIdOf(req);
    const workspace = deps.workspacePermission?.(tenantId) ?? null;
    res.setHeader('Cache-Control', 'no-store');
    res.json(
      buildCenterSnapshot({
        kernel: deps.kernel,
        store: deps.store,
        tenantId,
        workspace,
        policy: policyPosture(deps.kernel),
        vault: deps.cards?.getVault(),
      }),
    );
  });

  app.get('/api/security/secrets', (req, res) => {
    const tenantId = tenantIdOf(req);
    res.setHeader('Cache-Control', 'no-store');
    res.json({
      providerCredentials: providerCredentialInventory(deps.store),
      vault: vaultInventory(deps.cards?.getVault(), tenantId),
    });
  });

  app.post('/api/security/secrets/vault/:ref/rotate', (req, res) => {
    rotateSecret(deps, req, res);
  });

  app.delete('/api/security/secrets/vault/:ref', (req, res) => {
    revokeSecret(deps, req, res);
  });
}
