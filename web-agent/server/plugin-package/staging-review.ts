/**
 * server/plugin-package/staging-review.ts —— staging 内定位插件目录并做静态审查（零脚本执行）
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve, sep } from 'node:path';
import { locatePluginDir, pluginRelativeDir } from './locate';
import { acquirePackageSource } from './acquire';
import { flattenPermissions } from './permission-diff';
import type { Kernel } from '../../kernel';
import type { PluginManifest } from '../../kernel/types';
import { reviewPluginRuntimeSource } from '../../kernel/plugin-review';
import { validatePluginManifest } from '../../kernel/plugin-manifest';
import { scanSkillDirectory } from '../host/adapters/skills';
import { type ParsedPackageSource, normalizeRegistryUrl } from './sources';
import { computeTreeSha256, sha256Hex, sha512Sri } from './tarball';

const LIFECYCLE_KEYS = ['preinstall', 'install', 'postinstall', 'prepare'] as const;

export interface PackageReviewMeta {
  previewId: string;
  sourceKind: 'npm' | 'git' | 'tgz';
  sourceSpec: string;
  registryUrl?: string;
  version: string;
  integrity: string;
  tarballSha256: string;
  pluginDirRel: string;
  pluginSha256: string;
  packageSha256: string;
  pluginId: string;
  name: string;
  versionInManifest: string;
  permissions: string[];
  addedPermissions: string[];
  removedPermissions: string[];
  riskScore: number;
  riskSeverity: string;
  riskFindings: Array<{ ruleId: string; severity: string; title: string; detail: string; file: string }>;
  lifecycleScripts: Array<{ name: string; command: string }>;
  dependencies: string[];
  runtimeReviewIssues: string[];
  blockingErrors: string[];
  warnings: string[];
  createdAt: number;
}

function checkManifestAndConflict(opts: { kernel: Kernel; userPluginsDir: string; manifest: PluginManifest }): string[] {
  const out: string[] = [];
  try {
    validatePluginManifest(opts.manifest);
  } catch (err) {
    out.push(`plugin.json 清单校验失败：${err instanceof Error ? err.message : String(err)}`);
  }
  const existing = opts.manifest.id ? opts.kernel.plugins.get(opts.manifest.id) : undefined;
  if (
    existing &&
    !resolve(existing.dir)
      .toLowerCase()
      .startsWith(`${resolve(opts.userPluginsDir).toLowerCase()}${sep}`)
  ) {
    out.push(`插件 id「${opts.manifest.id}」已被内置目录插件占用，不允许外部包覆盖内置插件`);
  }
  return out;
}

function checkEntryAndRuntime(kernel: Kernel, pluginAbsDir: string, manifest: PluginManifest): string[] {
  if (!manifest.entry) return [];
  const entryPath = join(pluginAbsDir, manifest.entry);
  if (!existsSync(entryPath)) return [`入口文件不存在: ${manifest.entry}`];
  if (!manifest.permissions?.runtime) return [];
  const review = reviewPluginRuntimeSource(readFileSync(entryPath, 'utf8'), manifest.permissions.runtime, {
    allowedDependencies: kernel.config.get<string[]>('plugins.allowedDependencies', []),
  });
  return review.ok ? [] : review.issues.map((i) => `运行时权限审查未过：${i.message}`);
}

function assemblePreviewMeta(opts: {
  base: Pick<
    PackageReviewMeta,
    | 'previewId'
    | 'sourceKind'
    | 'sourceSpec'
    | 'registryUrl'
    | 'version'
    | 'integrity'
    | 'tarballSha256'
    | 'pluginDirRel'
    | 'pluginSha256'
    | 'packageSha256'
    | 'pluginId'
    | 'name'
    | 'versionInManifest'
    | 'blockingErrors'
    | 'runtimeReviewIssues'
  >;
  manifest: PluginManifest;
  pkgScripts: Record<string, string>;
  pkgDeps: string[];
  pluginAbsDir: string;
  kernel: Kernel;
}): PackageReviewMeta {
  const { manifest, pluginAbsDir, kernel } = opts;
  const risk = scanSkillDirectory({ dir: pluginAbsDir });
  const lifecycleScripts = LIFECYCLE_KEYS.flatMap((k) => {
    const cmd = opts.pkgScripts[k];
    return typeof cmd === 'string' && cmd.trim() ? [{ name: k, command: cmd }] : [];
  });
  const warnings: string[] = [];
  if (lifecycleScripts.length) {
    warnings.push('包声明了 npm 生命周期脚本：安装流程纯解包绝不执行这些命令（0 脚本执行）；命令内容仅在此静态列出供审查。');
  }
  if (risk.maxSeverity === 'critical' || risk.maxSeverity === 'high') {
    warnings.push(`风险扫描发现 ${risk.maxSeverity} 级风险（score=${risk.score}），确认安装前请核对下方风险详情。`);
  }
  const permissions = flattenPermissions(manifest.permissions);
  const existing = opts.base.pluginId ? kernel.plugins.get(opts.base.pluginId) : undefined;
  const prevPermissions = existing ? flattenPermissions(existing.manifest.permissions) : [];
  return {
    ...opts.base,
    permissions,
    addedPermissions: permissions.filter((p) => !prevPermissions.includes(p)),
    removedPermissions: prevPermissions.filter((p) => !permissions.includes(p)),
    riskScore: risk.score,
    riskSeverity: risk.maxSeverity,
    riskFindings: risk.findings
      .slice(0, 12)
      .map((f) => ({ ruleId: f.ruleId, severity: f.severity, title: f.title, detail: f.detail, file: f.file })),
    lifecycleScripts,
    dependencies: opts.pkgDeps,
    warnings,
    createdAt: Date.now(),
  };
}

interface BaseMetaFields
  extends Pick<
    PackageReviewMeta,
    | 'previewId'
    | 'sourceKind'
    | 'sourceSpec'
    | 'registryUrl'
    | 'version'
    | 'integrity'
    | 'tarballSha256'
    | 'pluginDirRel'
    | 'pluginSha256'
    | 'packageSha256'
    | 'pluginId'
    | 'name'
    | 'versionInManifest'
    | 'blockingErrors'
    | 'runtimeReviewIssues'
  > {}

function buildBaseMeta(input: {
  previewId: string;
  sourceKind: 'npm' | 'git' | 'tgz';
  sourceSpec: string;
  registryUrl?: string;
  version: string;
  integrity: string;
  tarballSha256: string;
  pluginDirRel: string;
  pluginSha256: string;
  pluginId: string;
  name: string;
  manifestVersion?: string;
  blockingErrors: string[];
}): BaseMetaFields {
  return {
    previewId: input.previewId,
    sourceKind: input.sourceKind,
    sourceSpec: input.sourceSpec,
    ...(input.registryUrl ? { registryUrl: input.registryUrl } : {}),
    version: input.version,
    integrity: input.integrity,
    tarballSha256: input.tarballSha256,
    pluginDirRel: input.pluginDirRel,
    pluginSha256: input.pluginSha256,
    packageSha256: sha256Hex(JSON.stringify({ version: input.version, pluginDirRel: input.pluginDirRel })),
    pluginId: input.pluginId,
    name: input.name,
    versionInManifest: input.manifestVersion || '',
    blockingErrors: input.blockingErrors,
    runtimeReviewIssues: input.blockingErrors.filter((b) => b.startsWith('运行时权限审查未过')),
  };
}

function buildBaseMetaFromAcquire(
  opts: { previewId: string; source: ParsedPackageSource; registryUrl?: string },
  acq: { tgzInfo?: { version: string }; unpackRoot: string; tgzSha256?: string; tgzIntegrity?: string },
  manifest: PluginManifest,
  pluginAbsDir: string,
  blockingErrors: string[],
): BaseMetaFields {
  const pluginSha256 = computeTreeSha256(pluginAbsDir);
  const fallbackSha = sha256Hex(pluginSha256);
  const version = acq.tgzInfo?.version || manifest.version || '0.0.0';
  const integrity = acq.tgzIntegrity || sha512Sri(Buffer.from(pluginSha256));
  return buildBaseMeta({
    previewId: opts.previewId,
    sourceKind: opts.source.kind,
    sourceSpec: opts.source.spec,
    ...(opts.registryUrl ? { registryUrl: opts.registryUrl } : {}),
    version,
    integrity,
    tarballSha256: acq.tgzSha256 || fallbackSha,
    pluginDirRel: pluginRelativeDir(acq.unpackRoot, pluginAbsDir),
    pluginSha256,
    pluginId: String(manifest.id || ''),
    name: manifest.name || String(manifest.id || ''),
    manifestVersion: String(manifest.version || ''),
    blockingErrors,
  });
}

export async function buildPackagePreview(opts: {
  previewId: string;
  source: ParsedPackageSource;
  registryUrl?: string;
  dataDir: string;
  userPluginsDir: string;
  kernel: Kernel;
  fetchImpl?: typeof fetch;
}): Promise<PackageReviewMeta> {
  const registryUrl = opts.source.kind === 'npm' ? normalizeRegistryUrl(opts.registryUrl) : undefined;
  const stagingDir = join(opts.dataDir, 'plugin-package-staging', opts.previewId);
  mkdirSync(stagingDir, { recursive: true });
  const acq = await acquirePackageSource(opts.source, registryUrl || '', stagingDir, opts.fetchImpl || fetch);
  const pkgJsonFile = join(acq.unpackRoot, 'package.json');
  const pkgJson = existsSync(pkgJsonFile)
    ? (JSON.parse(readFileSync(pkgJsonFile, 'utf8')) as { scripts?: Record<string, string>; dependencies?: Record<string, string> })
    : {};
  const pluginAbsDir = locatePluginDir(acq.unpackRoot);
  const manifest = JSON.parse(readFileSync(join(pluginAbsDir, 'plugin.json'), 'utf8')) as PluginManifest;
  const blockingErrors = [
    ...checkManifestAndConflict({ kernel: opts.kernel, userPluginsDir: opts.userPluginsDir, manifest }),
    ...checkEntryAndRuntime(opts.kernel, pluginAbsDir, manifest),
  ];
  const base = buildBaseMetaFromAcquire(
    { previewId: opts.previewId, source: opts.source, registryUrl },
    acq,
    manifest,
    pluginAbsDir,
    blockingErrors,
  );
  const pluginPkgFile = join(pluginAbsDir, 'package.json');
  const pluginPkgScripts =
    pluginPkgFile !== pkgJsonFile && existsSync(pluginPkgFile)
      ? ((JSON.parse(readFileSync(pluginPkgFile, 'utf8')) as { scripts?: Record<string, string> }).scripts ?? {})
      : {};
  const mergedScripts = { ...pkgJson.scripts, ...pluginPkgScripts };
  const meta = assemblePreviewMeta({
    base,
    manifest,
    pkgScripts: mergedScripts,
    pkgDeps: Object.keys(pkgJson.dependencies || {}),
    pluginAbsDir,
    kernel: opts.kernel,
  });
  writeFileSync(join(stagingDir, 'meta.json'), JSON.stringify({ meta, unpackRoot: acq.unpackRoot }, null, 2), 'utf8');
  return meta;
}
