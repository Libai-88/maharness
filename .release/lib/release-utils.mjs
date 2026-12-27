import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

export const SEMVER_RE = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;
export const HEX_SHA256_RE = /^[0-9a-f]{64}$/;

export function assertSemver(version, label = 'version') {
  if (typeof version !== 'string' || !SEMVER_RE.test(version)) {
    throw new Error(`${label} 必须是合法 semver：${String(version)}`);
  }
  return version;
}

export function assertReleaseTag(tag, version) {
  assertSemver(version);
  if (tag !== `v${version}`) {
    throw new Error(`tag 与 version 不一致：tag=${tag} version=${version}`);
  }
  return tag;
}

export function sha256File(file) {
  return createHash('sha256').update(readFileSync(file)).digest('hex');
}

export function sha256Text(text) {
  return createHash('sha256').update(text).digest('hex');
}

export function formatChecksums(entries) {
  return `${entries
    .slice()
    .sort((a, b) => a.name.localeCompare(b.name))
    .map((entry) => `${entry.sha256}  ${entry.name}`)
    .join('\n')}\n`;
}

export function parseChecksums(text, label = 'SHA256SUMS') {
  const entries = [];
  const seen = new Set();
  const lines = text.replace(/\r\n/g, '\n').split('\n');
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index].trim();
    if (!line) continue;
    const match = /^([0-9a-f]{64}) {2}(.+)$/.exec(line);
    if (!match) throw new Error(`${label} 第 ${index + 1} 行格式非法`);
    const [, sha256, rawName] = match;
    const name = rawName.trim();
    if (!name || name !== rawName || name.includes('/') || name.includes('\\') || name.includes('..')) {
      throw new Error(`${label} 第 ${index + 1} 行文件名非法：${rawName}`);
    }
    if (seen.has(name)) throw new Error(`${label} 存在重复文件：${name}`);
    seen.add(name);
    entries.push({ name, sha256 });
  }
  if (entries.length === 0) throw new Error(`${label} 为空`);
  return entries;
}

export function verifyChecksums(dir, entries, filesOnDisk) {
  const expected = new Map(entries.map((entry) => [entry.name, entry.sha256]));
  const actualFiles = new Set(filesOnDisk);
  const failures = [];
  for (const [name, sha256] of expected) {
    if (!actualFiles.has(name)) {
      failures.push(`缺少资产：${name}`);
      continue;
    }
    const actual = sha256File(join(dir, name));
    if (actual !== sha256) failures.push(`校验不一致：${name}（期望 ${sha256}，实际 ${actual}）`);
  }
  for (const name of actualFiles) {
    if (name === 'SHA256SUMS') continue;
    if (!expected.has(name)) failures.push(`未登记在 SHA256SUMS 的多余资产：${name}`);
  }
  if (failures.length) throw new Error(`发布资产完整性校验失败：\n- ${failures.join('\n- ')}`);
  return expected.size;
}