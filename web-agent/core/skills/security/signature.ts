/**
 * 技能目录树哈希与 Ed25519 签名（对标 Sigstore / cosign sign-blob 与 detached signature 实践）。
 * 签名对象：规范化后的目录树哈希（排除 skill-signature.json 本身），避免自引用循环。
 */
import { createHash, createPublicKey, sign, verify } from 'node:crypto';
import { existsSync, lstatSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import type { SignatureInfo } from './risk-types';

export const SKILL_SIGNATURE_FILE = 'skill-signature.json';

interface SkillSignaturePayload {
  version: 1;
  algorithm: 'ed25519';
  keyId: string;
  treeHash: string;
  publicKeyPem: string;
  signature: string;
}

export function normalizePem(pem: string): string {
  return `${String(pem ?? '')
    .replace(/\r\n/g, '\n')
    .trim()}\n`;
}

export function publicKeyFingerprint(publicKeyPem: string): string {
  const key = createPublicKey(normalizePem(publicKeyPem));
  if (key.asymmetricKeyType !== 'ed25519') throw new Error('仅支持 Ed25519 公钥');
  const der = key.export({ type: 'spki', format: 'der' });
  return `sha256:${createHash('sha256').update(der).digest('hex').slice(0, 32)}`;
}

function collectTreeHashes(root: string): string[] {
  const hashes: string[] = [];
  const stack: string[] = [root];
  let guard = 0;
  while (stack.length && guard < 20000) {
    guard += 1;
    const current = stack.pop() as string;
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      if (entry.name === '.git') continue;
      const full = join(current, entry.name);
      const rel = relative(root, full).split(sep).join('/');
      if (rel === SKILL_SIGNATURE_FILE) continue;
      if (entry.isDirectory()) {
        stack.push(full);
      } else if (entry.isFile()) {
        hashes.push(`${rel}\0${createHash('sha256').update(readFileSync(full)).digest('hex')}\n`);
      }
    }
  }
  return hashes.sort();
}

export function computeSkillTreeHash(root: string): string {
  return createHash('sha256').update(collectTreeHashes(root).join(''), 'utf8').digest('hex');
}

function signingBytes(keyId: string, treeHash: string, publicKeyPem: string): Buffer {
  const canonical = JSON.stringify({
    algorithm: 'ed25519',
    keyId,
    publicKeyFingerprint: publicKeyFingerprint(publicKeyPem),
    treeHash,
    version: 1,
  });
  return Buffer.from(canonical, 'utf8');
}

export function signSkillDirectory(dir: string, privateKeyPem: string, keyId: string): SkillSignaturePayload {
  const cleanKeyId = String(keyId || '').trim();
  if (!cleanKeyId) throw new Error('签名必须指定 keyId');
  const treeHash = computeSkillTreeHash(dir);
  const publicKeyPem = createPublicKey(normalizePem(privateKeyPem)).export({ type: 'spki', format: 'pem' }).toString();
  const signature = sign(null, signingBytes(cleanKeyId, treeHash, publicKeyPem), privateKeyPem).toString('base64');
  const payload: SkillSignaturePayload = {
    version: 1,
    algorithm: 'ed25519',
    keyId: cleanKeyId,
    treeHash,
    publicKeyPem: normalizePem(publicKeyPem),
    signature,
  };
  writeFileSync(join(dir, SKILL_SIGNATURE_FILE), `${JSON.stringify(payload, null, 2)}\n`, 'utf8');
  return payload;
}

interface RawSignature {
  algorithm?: unknown;
  keyId?: unknown;
  treeHash?: unknown;
  publicKeyPem?: unknown;
  signature?: unknown;
}

function parseSignatureFile(file: string): RawSignature | null {
  try {
    const raw = JSON.parse(readFileSync(file, 'utf8'));
    return raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as RawSignature) : null;
  } catch {
    return null;
  }
}

function verifyParsed(dir: string, data: RawSignature): SignatureInfo {
  if (data.algorithm !== 'ed25519' || typeof data.publicKeyPem !== 'string' || typeof data.signature !== 'string') {
    return { status: 'invalid', reason: '签名文件格式或算法不受支持（仅支持 ed25519）' };
  }
  try {
    const fingerprint = publicKeyFingerprint(data.publicKeyPem);
    const treeHash = computeSkillTreeHash(dir);
    const keyId = typeof data.keyId === 'string' ? data.keyId : '';
    const ok =
      typeof data.treeHash === 'string' &&
      data.treeHash === treeHash &&
      verify(null, signingBytes(keyId, treeHash, data.publicKeyPem), data.publicKeyPem, Buffer.from(data.signature, 'base64'));
    return ok
      ? { status: 'verified-untrusted', keyId, fingerprint }
      : { status: 'invalid', keyId, fingerprint, reason: '目录内容与签名哈希不一致或签名无效（文件可能被篡改）' };
  } catch (err) {
    return { status: 'invalid', reason: `签名解析失败: ${err instanceof Error ? err.message : String(err)}` };
  }
}

/** 校验目录签名并结合受信公钥指纹列表给出信任结论。 */
export function inspectSkillSignature(dir: string, trustedFingerprints: readonly string[]): SignatureInfo {
  const file = join(dir, SKILL_SIGNATURE_FILE);
  if (!existsSync(file)) return { status: 'unsigned', reason: '目录未附带 skill-signature.json' };
  try {
    if (!lstatSync(file).isFile() || lstatSync(file).size > 64 * 1024) {
      return { status: 'invalid', reason: '签名文件不是普通文件或体积异常' };
    }
  } catch {
    return { status: 'invalid', reason: '签名文件不可读' };
  }
  const data = parseSignatureFile(file);
  if (!data) return { status: 'invalid', reason: '签名文件不是合法 JSON' };
  const result = verifyParsed(dir, data);
  if (result.status !== 'verified-untrusted') return result;
  const trusted = !!result.fingerprint && trustedFingerprints.includes(result.fingerprint);
  return {
    ...result,
    status: trusted ? 'verified-trusted' : 'verified-untrusted',
    reason: trusted ? '签名有效且公钥在受信列表中' : '签名有效，但公钥不在受信列表中',
  };
}
