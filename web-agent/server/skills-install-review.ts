/**
 * 技能安装前安全审查守卫与只读扫描服务（路由复用）。
 * 核心规则：只在 staging 目录上扫描，拒绝时在 rename 发布之前抛出异常，目标目录零污染。
 */
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { Response } from 'express';
import { fmString, parseFrontMatter } from '../kernel/frontmatter';
import { evaluateInstallGate, loadSkillSecurityPolicy, scanSkillDirectory } from './host/adapters/skills';
import type { GateDecision, SkillRiskReport, SkillSecurityPolicy } from './host/adapters/skills';

interface MinimalKernel {
  rootDir?: string;
  paths?: { data: string };
  plugins?: {
    toolCatalog?: () => Array<{ tool: { name: string } }>;
  };
}

export interface SkillReviewFailurePayload {
  code: 'SKILL_SECURITY_BLOCKED' | 'SKILL_RISK_ACK_REQUIRED';
  message: string;
  report: SkillRiskReport;
  decision: GateDecision;
}

export class SkillReviewRejection extends Error {
  readonly status: number;
  readonly code: SkillReviewFailurePayload['code'];
  readonly report: SkillRiskReport;
  readonly decision: GateDecision;
  readonly details: { report: SkillRiskReport; decision: GateDecision };

  constructor(report: SkillRiskReport, decision: GateDecision) {
    super(decision.reasons.join('；') || '技能安全审查未通过');
    this.status = decision.decision === 'ack-required' ? 409 : 422;
    this.code = decision.decision === 'ack-required' ? 'SKILL_RISK_ACK_REQUIRED' : 'SKILL_SECURITY_BLOCKED';
    this.report = report;
    this.decision = decision;
    this.details = { report, decision };
  }

  toPayload(): SkillReviewFailurePayload {
    return { code: this.code, message: this.message, report: this.report, decision: this.decision };
  }
}

export function handleSkillReviewError(res: Response, error: unknown): boolean {
  if (error instanceof SkillReviewRejection) {
    res.status(error.status).json({ error: error.message, code: error.code, review: error.toPayload() });
    return true;
  }
  return false;
}

function availableToolNames(kernel: MinimalKernel): string[] | undefined {
  try {
    return kernel.plugins?.toolCatalog ? kernel.plugins.toolCatalog().map((entry) => entry.tool.name) : undefined;
  } catch {
    return undefined;
  }
}

function installedSkillVersions(userSkillsDir: string): Record<string, string | undefined> {
  const map: Record<string, string | undefined> = {};
  try {
    if (!existsSync(userSkillsDir)) return map;
    for (const entry of readdirSync(userSkillsDir, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const guide = `${userSkillsDir}/${entry.name}/SKILL.md`;
      if (!existsSync(guide)) continue;
      try {
        map[entry.name] = fmString(parseFrontMatter(readFileSync(guide, 'utf8')).data, 'version') || undefined;
      } catch {
        /* 单个技能元数据损坏不影响其它依赖诊断 */
      }
    }
  } catch {
    /* 目录不可读时返回已收集结果 */
  }
  return map;
}

export function runSkillSecurityScan(input: {
  dir: string;
  skillName?: string;
  dataDir: string;
  kernel?: MinimalKernel;
  policy?: SkillSecurityPolicy;
}): { report: SkillRiskReport; decision: GateDecision } {
  const policy = input.policy ?? loadSkillSecurityPolicy(input.dataDir);
  const report = scanSkillDirectory({
    dir: input.dir,
    skillName: input.skillName,
    availableTools: input.kernel ? availableToolNames(input.kernel) : undefined,
    installedVersions: installedSkillVersions(input.kernel?.paths?.data ? `${input.kernel.paths.data}/skills` : `${input.dataDir}/skills`),
    trustedFingerprints: policy.trustedPublishers.map((p) => p.fingerprint),
  });
  return { report, decision: evaluateInstallGate(policy, report, false) };
}

export function createInstallReviewHook(input: {
  dataDir: string;
  kernel: MinimalKernel;
  acknowledgeRisk: boolean;
}): (stagingSkillDir: string) => void {
  return (stagingSkillDir: string) => {
    const policy = loadSkillSecurityPolicy(input.dataDir);
    const { report } = runSkillSecurityScan({
      dir: stagingSkillDir,
      dataDir: input.dataDir,
      kernel: input.kernel,
      policy,
    });
    const finalDecision = evaluateInstallGate(policy, report, input.acknowledgeRisk);
    if (finalDecision.decision !== 'allow') throw new SkillReviewRejection(report, finalDecision);
  };
}

/** 在线市场包安装前预检：写入临时目录扫描，扫描后立即清理，绝不发布到 skills 目录。 */
export function withTempSkillPreview<T>(
  contents: Map<string, Buffer>,
  name: string,
  dataDir: string,
  fn: (stagingSkillDir: string) => T,
): T {
  mkdirSync(dataDir, { recursive: true });
  const temp = mkdtempSync(join(dataDir, 'skill-preview-'));
  try {
    const root = join(temp, name);
    for (const [rel, content] of contents) {
      const target = join(root, ...rel.split('/'));
      mkdirSync(dirname(target), { recursive: true });
      writeFileSync(target, content);
    }
    return fn(root);
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
}

/** 本地市场目录安装也走 staging → 安全审查 → rename，替代原先的直写目标目录。 */
export function stageAndPublishLocalSkill(input: {
  src: string;
  name: string;
  userSkillsDir: string;
  dataDir: string;
  reviewStaging: (stagingSkillDir: string) => void;
}): void {
  mkdirSync(input.userSkillsDir, { recursive: true });
  mkdirSync(input.dataDir, { recursive: true });
  const staging = mkdtempSync(join(input.dataDir, 'skill-local-install-'));
  try {
    const stagedSkill = join(staging, input.name);
    cpSync(input.src, stagedSkill, { recursive: true });
    input.reviewStaging(stagedSkill);
    renameSync(stagedSkill, join(input.userSkillsDir, input.name));
  } finally {
    rmSync(staging, { recursive: true, force: true });
  }
}
