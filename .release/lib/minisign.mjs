/**
 * .release/lib/minisign.mjs —— Ed25519 发布签名（minisign 风格文本格式，零依赖）。
 *
 * 目的：更新器除了 SHA-256（来自同一 Release，可能被同时替换）之外，再校验一份由离线私钥签名的
 * 独立发布签名（`setup.exe.sig`），公钥内置在桌面端里。签名格式沿用 minisign 的文本布局：
 *
 *   untrusted comment: maharness release signature
 *   base64( "ED" + keyId(8) + signature(64) )        // ED = 对 blake2b-512(content) 的 Ed25519 签名
 *   trusted comment: timestamp:<unix>\tfile:<name>
 *   base64( globalSignature(64) )                     // 对 signature || trustedComment 的 Ed25519 签名
 *
 * 公钥文本：base64( "Ed" + keyId(8) + publicKey(32) )，keyId = sha256(publicKey)[0..8)。
 * 私钥（仅存于 CI Secret）：base64( seed(32) + publicKey(32) )。
 */
import { createHash, createPrivateKey, createPublicKey, generateKeyPairSync, sign, verify } from 'node:crypto';

const PUBLIC_PREFIX = Buffer.from('Ed', 'ascii');
const SIGNATURE_PREFIX = Buffer.from('ED', 'ascii');
const PKCS8_ED25519_PREFIX = Buffer.from('302e020100300506032b657004220420', 'hex');

function blake2b512(data) {
  return createHash('blake2b512').update(data).digest();
}

function keyIdOf(publicKeyRaw) {
  return createHash('sha256').update(publicKeyRaw).digest().subarray(0, 8);
}

function privateKeyFromSeed(seed) {
  return createPrivateKey({ key: Buffer.concat([PKCS8_ED25519_PREFIX, seed]), format: 'der', type: 'pkcs8' });
}

function publicRawFromSeed(seed) {
  const spki = createPublicKey(privateKeyFromSeed(seed)).export({ format: 'der', type: 'spki' });
  return spki.subarray(spki.length - 32);
}

/** 生成一对新的签名密钥（base64 文本）。 */
export function generateSigningKeyPair() {
  const { privateKey } = generateKeyPairSync('ed25519');
  const der = privateKey.export({ format: 'der', type: 'pkcs8' });
  const seed = der.subarray(der.length - 32);
  const pub = publicRawFromSeed(seed);
  return {
    secretKey: Buffer.concat([seed, pub]).toString('base64'),
    publicKey: formatPublicKey(pub),
  };
}

export function formatPublicKey(publicKeyRaw) {
  return Buffer.concat([PUBLIC_PREFIX, keyIdOf(publicKeyRaw), publicKeyRaw]).toString('base64');
}

export function parsePublicKey(publicKeyText) {
  const raw = Buffer.from(String(publicKeyText).trim(), 'base64');
  if (raw.length !== 42 || !raw.subarray(0, 2).equals(PUBLIC_PREFIX)) throw new Error('公钥格式非法（应为 42 字节 Ed 公钥）');
  return { keyId: raw.subarray(2, 10), publicKey: raw.subarray(10, 42) };
}

export function parseSecretKey(secretKeyText) {
  const raw = Buffer.from(String(secretKeyText).trim(), 'base64');
  if (raw.length !== 64) throw new Error('私钥格式非法（应为 64 字节 seed+publicKey）');
  const seed = raw.subarray(0, 32);
  const publicKey = raw.subarray(32, 64);
  if (!publicRawFromSeed(seed).equals(publicKey)) throw new Error('私钥与公钥不匹配');
  return { seed, publicKey, keyId: keyIdOf(publicKey) };
}

/** 对内容生成 minisign 风格签名文本。 */
export function signContent(content, secretKeyText, { timestamp = Math.floor(Date.now() / 1000), fileName = 'file' } = {}) {
  const { seed, keyId } = parseSecretKey(secretKeyText);
  const privateKey = privateKeyFromSeed(seed);
  const signature = sign(null, blake2b512(content), privateKey);
  const trustedComment = `timestamp:${timestamp}\tfile:${fileName}`;
  const globalSignature = sign(null, Buffer.concat([signature, Buffer.from(trustedComment, 'utf8')]), privateKey);
  return [
    'untrusted comment: maharness release signature',
    Buffer.concat([SIGNATURE_PREFIX, keyId, signature]).toString('base64'),
    `trusted comment: ${trustedComment}`,
    globalSignature.toString('base64'),
  ].join('\n') + '\n';
}

/** 校验签名文本；返回 { ok, reason, trustedComment }。 */
export function verifyContent(content, signatureText, publicKeyText) {
  try {
    const { keyId, publicKey } = parsePublicKey(publicKeyText);
    const lines = String(signatureText).split(/\r?\n/).filter((line) => line.length > 0);
    if (lines.length !== 4) return { ok: false, reason: '签名文件应为 4 行' };
    if (!lines[0].startsWith('untrusted comment:')) return { ok: false, reason: '缺少 untrusted comment 行' };
    if (!lines[2].startsWith('trusted comment: ')) return { ok: false, reason: '缺少 trusted comment 行' };
    const sigBlob = Buffer.from(lines[1], 'base64');
    if (sigBlob.length !== 74 || !sigBlob.subarray(0, 2).equals(SIGNATURE_PREFIX)) return { ok: false, reason: '签名块格式非法' };
    if (!sigBlob.subarray(2, 10).equals(keyId)) return { ok: false, reason: '签名 keyId 与内置公钥不匹配' };
    const signature = sigBlob.subarray(10, 74);
    const trustedComment = lines[2].slice('trusted comment: '.length);
    const globalSignature = Buffer.from(lines[3], 'base64');
    if (globalSignature.length !== 64) return { ok: false, reason: '全局签名格式非法' };
    const publicKeyObject = createPublicKey({
      key: Buffer.concat([Buffer.from('302a300506032b6570032100', 'hex'), publicKey]),
      format: 'der',
      type: 'spki',
    });
    const globalOk = verify(null, Buffer.concat([signature, Buffer.from(trustedComment, 'utf8')]), publicKeyObject, globalSignature);
    if (!globalOk) return { ok: false, reason: '全局签名校验失败（trusted comment 被篡改）' };
    const contentOk = verify(null, blake2b512(content), publicKeyObject, signature);
    if (!contentOk) return { ok: false, reason: '内容签名校验失败（文件被篡改）' };
    return { ok: true, trustedComment };
  } catch (error) {
    return { ok: false, reason: error instanceof Error ? error.message : String(error) };
  }
}
