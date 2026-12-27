/**
 * 技能目录静态风险扫描器：文件树检查、规则引擎、frontmatter 权限声明与依赖冲突诊断。
 */
import { accessSync, constants, existsSync, lstatSync, readdirSync, readFileSync } from 'node:fs';
import { delimiter, extname, join, relative, sep } from 'node:path';
import { manifestList, parseSkillManifest } from './manifest';
import { scanTextWithRules } from './risk-rules';
import { computeSkillTreeHash, inspectSkillSignature } from './signature';
import {
  type DependencyIssue,
  type RiskFinding,
  type RiskSeverity,
  type SignatureInfo,
  SEVERITY_ORDER,
  SEVERITY_WEIGHT,
  type SkillRiskReport,
} from './risk-types';

const SKIP_DIRS = new Set(['.git', 'node_modules', '__pycache__', '.venv', 'venv']);
const BINARY_EXTS = new Set(['.exe', '.dll', '.so', '.dylib', '.bat', '.cmd']);
const TEXT_EXTS = new Set([
  '.md',
  '.markdown',
  '.txt',
  '.json',
  '.yaml',
  '.yml',
  '.toml',
  '.ini',
  '.cfg',
  '.xml',
  '.html',
  '.css',
  '.js',
  '.mjs',
  '.cjs',
  '.ts',
  '.tsx',
  '.jsx',
  '.py',
  '.sh',
  '.bash',
  '.ps1',
  '.bat',
  '.cmd',
  '.rb',
  '.go',
  '.rs',
]);
const MAX_FILE_BYTES = 512 * 1024;
const MAX_FILES = 2000;

export interface ScanSkillOptions {
  dir: string;
  skillName?: string;
  availableTools?: string[];
  env?: NodeJS.ProcessEnv;
  checkBin?: (name: string) => boolean;
  installedVersions?: Record<string, string | undefined>;
  trustedFingerprints?: string[];
}

interface ScanBucket {
  findings: RiskFinding[];
  bytesScanned: number;
  filesScanned: number;
  skippedFiles: number;
  counter: number;
}

export function defaultCheckBin(bin: string, env: NodeJS.ProcessEnv = process.env): boolean {
  if (!/^[A-Za-z0-9_.-]{1,64}$/.test(bin)) return false;
  const paths = (env.PATH ?? '').split(delimiter).filter(Boolean);
  const exts = process.platform === 'win32' ? (env.PATHEXT ?? '.EXE;.CMD;.BAT;.COM').split(';') : [''];
  for (const dir of paths) {
    for (const ext of exts) {
      const candidate = join(dir, `${bin}${ext}`);
      try {
        if (!lstatSync(candidate).isFile()) continue;
        accessSync(candidate, constants.X_OK);
        return true;
      } catch {
        /* 继续找下一个 PATH 目录 */
      }
    }
  }
  return false;
}

function isTextFile(name: string, size: number): boolean {
  if (TEXT_EXTS.has(extname(name).toLowerCase())) return true;
  return size <= 64 * 1024;
}

function addFinding(bucket: ScanBucket, finding: Omit<RiskFinding, 'id'>): void {
  bucket.counter += 1;
  bucket.findings.push({ ...finding, id: `${finding.ruleId}-${bucket.counter}` });
}

function scanOneFile(full: string, rel: string, bucket: ScanBucket): void {
  const stat = lstatSync(full);
  if (stat.size > MAX_FILE_BYTES) {
    bucket.skippedFiles += 1;
    addFinding(bucket, {
      ruleId: 'oversized-file-skipped',
      severity: 'low',
      category: 'manifest',
      title: '单文件过大未做全文扫描',
      detail: `文件大小 ${stat.size} 字节超过 512KB 扫描上限，仅按文件清单计入。`,
      file: rel,
      line: 0,
    });
    return;
  }
  if (!isTextFile(rel, stat.size)) {
    bucket.skippedFiles += 1;
    return;
  }
  const buffer = readFileSync(full);
  if (buffer.includes(0)) {
    bucket.skippedFiles += 1;
    return;
  }
  const text = buffer.toString('utf8');
  bucket.bytesScanned += stat.size;
  bucket.filesScanned += 1;
  scanTextWithRules(text, rel, (finding) => addFinding(bucket, finding));
}

function scanManifestFrontmatter(rel: string, text: string, bucket: ScanBucket): void {
  const data = parseSkillManifest(text);
  const allowed = manifestList(data, 'allowed-tools');
  if (allowed.some((entry) => entry === '*' || /\*.*(?:powershell|shell|bash|cmd)/i.test(entry))) {
    addFinding(bucket, {
      ruleId: 'broad-tool-wildcard',
      severity: 'high',
      category: 'manifest',
      title: '技能声明过宽工具权限通配',
      detail: `allowed-tools 声明 ${allowed.join(', ')}，赋予技能不受限工具调用能力。`,
      file: rel,
      line: 1,
      evidence: `allowed-tools: ${allowed.join(', ')}`,
    });
  }
  const bodyChars = Buffer.byteLength(text, 'utf8');
  if (bodyChars > 32 * 1024) {
    addFinding(bucket, {
      ruleId: 'oversized-skill-md',
      severity: 'low',
      category: 'manifest',
      title: 'SKILL.md 体积偏大（上下文膨胀风险）',
      detail: `SKILL.md 为 ${bodyChars} 字节，超过 32KB 建议精简，避免注入上下文挤占预算。`,
      file: rel,
      line: 1,
    });
  }
  if (!('description' in data)) {
    addFinding(bucket, {
      ruleId: 'missing-description',
      severity: 'info',
      category: 'manifest',
      title: '缺少 description 元数据',
      detail: 'frontmatter 未声明 description，不利于安装前判断技能真实用途。',
      file: rel,
      line: 1,
    });
  }
}

function walkTree(root: string, bucket: ScanBucket): void {
  const stack: { dir: string; depth: number }[] = [{ dir: root, depth: 0 }];
  while (stack.length) {
    const current = stack.pop() as { dir: string; depth: number };
    if (current.depth > 16) {
      bucket.skippedFiles += 1;
      continue;
    }
    for (const entry of readdirSync(current.dir, { withFileTypes: true })) {
      const full = join(current.dir, entry.name);
      const rel = relative(root, full).split(sep).join('/');
      if (entry.isSymbolicLink()) {
        addFinding(bucket, {
          ruleId: 'symlink-entry',
          severity: 'critical',
          category: 'symlink',
          title: '包含符号链接条目',
          detail: '技能目录内的符号链接可能把读取/执行重定向到工作区外的敏感文件，正式导入已默认拒绝。',
          file: rel,
          line: 0,
        });
      } else if (entry.isDirectory()) {
        if (!SKIP_DIRS.has(entry.name)) stack.push({ dir: full, depth: current.depth + 1 });
      } else if (entry.isFile()) {
        if (BINARY_EXTS.has(extname(entry.name).toLowerCase())) {
          addFinding(bucket, {
            ruleId: 'bundled-executable-binary',
            severity: 'medium',
            category: 'exec',
            title: '目录内附带可执行二进制或批处理',
            detail: '不可通过静态文本规则审查其二进制行为，安装前需确认来源可信。',
            file: rel,
            line: 0,
          });
          continue;
        }
        scanOneFile(full, rel, bucket);
        if (rel === 'SKILL.md' && bucket.filesScanned > 0) {
          try {
            scanManifestFrontmatter(rel, readFileSync(full, 'utf8'), bucket);
          } catch {
            /* 已在上一步统计或失败 */
          }
        }
      }
      if (bucket.filesScanned > MAX_FILES) return;
    }
  }
}

function parseSemver(v: string): [number, number, number] | null {
  const m = /^(\d+)\.(\d+)\.(\d+)/.exec(String(v).trim().replace(/^v/, ''));
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
}

function compareSemver(a: [number, number, number], b: [number, number, number]): number {
  for (let i = 0; i < 3; i += 1) if (a[i] !== b[i]) return a[i] - b[i];
  return 0;
}

/** 轻量范围匹配：支持精确、^、~、* 与纯 major/minor 前缀，覆盖技能 requires 声明。 */
export function versionSatisfies(version: string, range: string): boolean {
  const clean = String(range ?? '').trim();
  if (!clean || clean === '*' || clean.toLowerCase() === 'latest') return true;
  const ver = parseSemver(version);
  if (!ver) return false;
  return clean.split('||').some((part) => matchesSimpleRange(ver, part.trim()));
}

function matchesSimpleRange(ver: [number, number, number], part: string): boolean {
  if (!part || part === '*') return true;
  if (part.startsWith('^') || part.startsWith('~')) {
    const base = parseSemver(part.slice(1).replace(/\.0$/, (m) => (part.slice(1).split('.').length === 2 ? '.0.0' : m)));
    if (!base) return false;
    if (compareSemver(ver, base) < 0) return false;
    const upper: [number, number, number] = part.startsWith('~')
      ? [base[0], base[1] + 1, 0]
      : base[0] > 0
        ? [base[0] + 1, 0, 0]
        : [0, base[1] + 1, 0];
    return compareSemver(ver, upper) < 0;
  }
  const segs = part.replace(/^v/, '').split('.');
  const prefix = segs.slice(0, Math.min(3, segs.length)).map(Number);
  return prefix.every((n, i) => Number.isFinite(n) && ver[i] === n);
}

function splitSkillRequirement(raw: string): { name: string; range?: string } {
  const at = raw.lastIndexOf('@');
  return at > 0 ? { name: raw.slice(0, at).trim(), range: raw.slice(at + 1).trim() } : { name: raw.trim() };
}

function collectSkillDeps(fm: Record<string, unknown>): { dep: string; range?: string }[] {
  const requires = fm.requires;
  const out: { dep: string; range?: string }[] = [];
  if (Array.isArray(requires)) {
    for (const item of requires) {
      const parsed = splitSkillRequirement(String(item));
      if (parsed.name) out.push({ dep: parsed.name, range: parsed.range });
    }
  } else if (requires && typeof requires === 'object') {
    for (const [name, range] of Object.entries(requires as Record<string, unknown>)) {
      out.push({ dep: name, range: typeof range === 'string' ? range : undefined });
    }
  } else if (typeof requires === 'string' && requires.trim()) {
    out.push({ dep: splitSkillRequirement(requires.trim()).name, range: splitSkillRequirement(requires.trim()).range });
  }
  return out;
}

type SkillDepDecl = { dep: string; range?: string };

function checkSkillDepIssues(deps: SkillDepDecl[], installed: Record<string, string | undefined>): DependencyIssue[] {
  const issues: DependencyIssue[] = [];
  for (const { dep, range } of deps) {
    const actual = installed[dep];
    if (actual === undefined) {
      issues.push({
        kind: 'skill',
        name: dep,
        expected: range,
        severity: 'medium',
        message: `依赖技能「${dep}」未安装${range ? `（需要 ${range}）` : ''}`,
      });
    } else if (range && !versionSatisfies(actual, range)) {
      issues.push({
        kind: 'skill',
        name: dep,
        expected: range,
        actual,
        severity: 'high',
        message: `依赖技能「${dep}」版本 ${actual} 不满足声明范围 ${range}`,
      });
    }
  }
  return issues;
}

function diagnoseDependencies(dir: string, opts: ScanSkillOptions): DependencyIssue[] {
  const guide = join(dir, 'SKILL.md');
  if (!existsSync(guide)) return [];
  const fm = parseSkillManifest(readFileSync(guide, 'utf8'));
  const env = opts.env ?? process.env;
  const checkBin = opts.checkBin ?? ((name: string) => defaultCheckBin(name, env));
  const issues = checkSkillDepIssues(collectSkillDeps(fm), opts.installedVersions ?? {});
  for (const bin of manifestList(fm, 'requires-bins')) {
    if (!checkBin(bin))
      issues.push({ kind: 'binary', name: bin, severity: 'medium', message: `声明的外部命令 ${bin} 未在当前 PATH 中找到` });
  }
  for (const envName of manifestList(fm, 'requires-env')) {
    if (!Object.hasOwn(env, envName) || env[envName] === '') {
      issues.push({
        kind: 'env',
        name: envName,
        severity: 'low',
        message: `依赖的环境变量 ${envName} 未设置（技能运行所需凭据/开关可能缺失）`,
      });
    }
  }
  const tools = opts.availableTools ? new Set(opts.availableTools) : null;
  if (tools) {
    for (const tool of manifestList(fm, 'requires-tools')) {
      if (!tools.has(tool))
        issues.push({ kind: 'tool', name: tool, severity: 'medium', message: `依赖的内核工具 ${tool} 当前未注册或已被禁用` });
    }
  }
  return issues;
}

function summarizeScore(
  bucket: ScanBucket,
  signature: SignatureInfo,
  dependencies: DependencyIssue[],
): { score: number; maxSeverity: RiskSeverity | 'none' } {
  let score = signature.status === 'invalid' ? 35 : 0;
  let maxOrder = -1;
  for (const f of bucket.findings) {
    score += SEVERITY_WEIGHT[f.severity];
    maxOrder = Math.max(maxOrder, SEVERITY_ORDER[f.severity]);
  }
  for (const d of dependencies) {
    maxOrder = Math.max(maxOrder, SEVERITY_ORDER[d.severity]);
  }
  if (maxOrder === 4) score = Math.max(score, 90);
  else if (maxOrder === 3) score = Math.max(score, 60);
  else if (maxOrder === 2) score = Math.max(score, 30);
  return {
    score: Math.min(100, score),
    maxSeverity:
      maxOrder < 0 ? 'none' : ((Object.keys(SEVERITY_ORDER) as RiskSeverity[]).find((k) => SEVERITY_ORDER[k] === maxOrder) ?? 'none'),
  };
}

/** 对目录执行只读静态扫描：不执行任何脚本、不发网络请求。 */
export function scanSkillDirectory(opts: ScanSkillOptions): SkillRiskReport {
  const started = Date.now();
  const bucket: ScanBucket = { findings: [], bytesScanned: 0, filesScanned: 0, skippedFiles: 0, counter: 0 };
  if (existsSync(opts.dir) && lstatSync(opts.dir).isDirectory()) walkTree(opts.dir, bucket);
  const signature = inspectSkillSignature(opts.dir, opts.trustedFingerprints ?? []);
  const dependencies = diagnoseDependencies(opts.dir, opts);
  const { score, maxSeverity } = summarizeScore(bucket, signature, dependencies);
  const treeHash = existsSync(opts.dir) ? computeSkillTreeHash(opts.dir) : '';
  return {
    skillName: opts.skillName || relative(process.cwd(), opts.dir).split(sep).pop() || 'skill',
    filesScanned: bucket.filesScanned,
    bytesScanned: bucket.bytesScanned,
    skippedFiles: bucket.skippedFiles,
    treeHash,
    score,
    maxSeverity,
    findings: bucket.findings.slice(0, 500),
    dependencies: dependencies.slice(0, 100),
    signature,
    scannedAt: started,
    durationMs: Date.now() - started,
  };
}
