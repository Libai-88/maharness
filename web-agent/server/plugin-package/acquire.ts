/**
 * server/plugin-package/acquire.ts —— 从 npm / tgz / git 获取包并解包到 staging（纯解包或沙箱 git clone，零脚本执行）
 */
import { cpSync, existsSync, mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { cloneGitToDir, fetchLocalTgz, fetchNpmTarball, type FetchedTarball, type ParsedPackageSource } from './sources';
import { extractTarGzToDir, sha256Hex, verifyIntegrity } from './tarball';

function unpackTgzBuffer(tgz: Buffer, integrity: string | undefined, unpackRoot: string) {
  const verifiedIntegrity = verifyIntegrity(tgz, integrity);
  extractTarGzToDir(tgz, unpackRoot);
  return { unpackRoot, tgzSha256: sha256Hex(tgz), tgzIntegrity: verifiedIntegrity };
}

async function acquireGitOrLocalDir(spec: string, unpackRoot: string): Promise<{ unpackRoot: string }> {
  const gitDir = join(unpackRoot, 'repo');
  try {
    await cloneGitToDir(spec, gitDir);
  } catch (err) {
    const localDir = resolve(spec);
    const looksLikePluginDir = existsSync(join(localDir, 'plugin.json')) || existsSync(join(localDir, 'package.json'));
    if (looksLikePluginDir) {
      cpSync(localDir, gitDir, { recursive: true });
      return { unpackRoot: gitDir };
    }
    throw err;
  }
  return { unpackRoot: gitDir };
}

export async function acquirePackageSource(
  source: ParsedPackageSource,
  registryUrl: string,
  stagingDir: string,
  fetchImpl: typeof fetch,
): Promise<{ tgzInfo?: FetchedTarball; unpackRoot: string; tgzSha256?: string; tgzIntegrity?: string }> {
  const unpackRoot = join(stagingDir, 'unpack');
  mkdirSync(unpackRoot, { recursive: true });
  if (source.kind === 'npm') {
    const info = await fetchNpmTarball(
      { packageName: source.packageName ?? source.spec, ...(source.versionRange ? { versionRange: source.versionRange } : {}) },
      registryUrl,
      fetchImpl,
    );
    return { tgzInfo: info, ...unpackTgzBuffer(info.tgz, info.integrity, unpackRoot) };
  }
  if (source.kind === 'tgz') {
    const info = fetchLocalTgz(source.spec);
    return { tgzInfo: info, ...unpackTgzBuffer(info.tgz, info.integrity, unpackRoot) };
  }
  return acquireGitOrLocalDir(source.spec, unpackRoot);
}
