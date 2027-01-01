#!/usr/bin/env node
/**
 * scripts/verify-updater-signature.mjs —— 桌面更新器的独立发布签名校验（随桌面包分发）。
 *
 * 由桌面壳 updater.rs 在下载完安装包与 `<setup>.sig` 后调用：
 *   node scripts/verify-updater-signature.mjs <file> <sigFile> <publicKeyBase64>
 * 校验通过退出码 0 并输出 `ok`；否则退出码 1 并在 stderr 打印明确原因。
 *
 * 格式与 .release/lib/minisign.mjs 一致（minisign 风格：ED = 对 blake2b-512 内容的 Ed25519 签名，
 * 另有覆盖 signature || trusted comment 的全局签名）。本文件必须零外部依赖，因为桌面包只带 node.exe。
 */
import { createHash, createPublicKey, verify } from 'node:crypto';
import { readFileSync } from 'node:fs';

const [file, sigFile, publicKeyText] = process.argv.slice(2);
if (!file || !sigFile || !publicKeyText) {
  console.error('用法：verify-updater-signature.mjs <file> <sigFile> <publicKeyBase64>');
  process.exit(2);
}

function fail(reason) {
  console.error(`发布签名校验失败：${reason}`);
  process.exit(1);
}

let rawPublic;
try {
  rawPublic = Buffer.from(publicKeyText.trim(), 'base64');
} catch {
  fail('内置公钥不是合法 base64');
}
if (!rawPublic || rawPublic.length !== 42 || rawPublic.subarray(0, 2).toString('ascii') !== 'Ed') fail('内置公钥格式非法');
const keyId = rawPublic.subarray(2, 10);
const publicKeyRaw = rawPublic.subarray(10, 42);

let lines;
try {
  lines = readFileSync(sigFile, 'utf8')
    .split(/\r?\n/)
    .filter((line) => line.length > 0);
} catch (error) {
  fail(`无法读取签名文件：${error instanceof Error ? error.message : String(error)}`);
}
if (lines.length !== 4) fail('签名文件应为 4 行');
if (!lines[0].startsWith('untrusted comment:')) fail('缺少 untrusted comment 行');
if (!lines[2].startsWith('trusted comment: ')) fail('缺少 trusted comment 行');

const sigBlob = Buffer.from(lines[1], 'base64');
if (sigBlob.length !== 74 || sigBlob.subarray(0, 2).toString('ascii') !== 'ED') fail('签名块格式非法');
if (!sigBlob.subarray(2, 10).equals(keyId)) fail('签名 keyId 与内置公钥不匹配');
const signature = sigBlob.subarray(10, 74);
const trustedComment = lines[2].slice('trusted comment: '.length);
const globalSignature = Buffer.from(lines[3], 'base64');
if (globalSignature.length !== 64) fail('全局签名格式非法');

const publicKeyObject = createPublicKey({
  key: Buffer.concat([Buffer.from('302a300506032b6570032100', 'hex'), publicKeyRaw]),
  format: 'der',
  type: 'spki',
});

const globalOk = verify(null, Buffer.concat([signature, Buffer.from(trustedComment, 'utf8')]), publicKeyObject, globalSignature);
if (!globalOk) fail('全局签名校验失败（trusted comment 被篡改）');

let content;
try {
  content = readFileSync(file);
} catch (error) {
  fail(`无法读取待校验文件：${error instanceof Error ? error.message : String(error)}`);
}
const digest = createHash('blake2b512').update(content).digest();
if (!verify(null, digest, publicKeyObject, signature)) fail('内容签名校验失败（文件被篡改）');
console.log(`ok ${trustedComment}`);
