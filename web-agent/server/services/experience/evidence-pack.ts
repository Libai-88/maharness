import type { RunEvidencePack } from '../../../contracts/api';
import type { RunRecord } from '../../../kernel/run';
import type { Store } from '../../db';
import type { ReviewEvidenceRef } from '../../experience-store';
import { EvidenceService } from '../../evidence/service';
import { expandRunTree, jsonText } from './shared';

/** 证据包只读视图：只保留摘要与引用，不复制 prompt / 大日志 / 源版本指纹。 */
export function evidencePackView(pack: RunEvidencePack) {
  return {
    version: pack.version,
    status: pack.status,
    displayTier: pack.displayTier,
    generatedAt: pack.generatedAt,
    summary: pack.summary,
    risk: {
      level: pack.riskHint.level,
      tags: pack.riskHint.tags,
      reasons: pack.riskHint.reasons,
      recommendedChecks: pack.riskHint.recommendedChecks,
      requiredChecks: pack.riskHint.requiredChecks,
    },
    checks: pack.checks,
    skippedChecks: pack.skippedChecks,
    openRisks: pack.openRisks,
    artifacts: pack.artifacts.slice(0, 8).map((item) => ({
      id: item.id,
      kind: item.kind,
      label: item.label,
      freshness: item.freshness,
      ...(item.locator ? { locator: item.locator } : {}),
    })),
    evidenceRefs: pack.evidenceRefs.slice(0, 12).map((item) => ({
      id: item.id,
      kind: item.kind,
      label: item.label,
      freshness: item.freshness,
    })),
    riskAcceptances: pack.riskAcceptances.slice(0, 4).map((item) => ({
      scope: item.scope,
      remainingRisk: item.remainingRisk,
      acceptedBy: item.acceptedBy,
      acceptedAt: item.acceptedAt,
    })),
  };
}

/** 在每个运行的目标引用之后插入交付证据包引用，供证据规划/快速路径按引用读取摘要。 */
export function withEvidencePacks(index: ReviewEvidenceRef[], packs: ReadonlyMap<string, RunEvidencePack>): ReviewEvidenceRef[] {
  const refs: ReviewEvidenceRef[] = [];
  for (const item of index) {
    refs.push(item);
    if (item.kind !== 'goal') continue;
    const pack = packs.get(item.runId);
    if (!pack) continue;
    refs.push({
      id: `run:${item.runId}:evidence`,
      kind: 'evidence',
      runId: item.runId,
      label: `交付证据包 v${pack.version} · ${pack.status} · 风险 ${pack.riskHint.level}`,
      size: jsonText(pack.summary).length,
    });
  }
  return refs;
}

/** 为复盘选中的运行树生成/复用当前证据包；单个失败只跳过该运行，不阻塞复盘创建。 */
export function collectEvidencePacks(store: Store, runs: RunRecord[], now: number): Map<string, RunEvidencePack> {
  const packs = new Map<string, RunEvidencePack>();
  const evidence = new EvidenceService(store.evidence, store.runs);
  for (const run of expandRunTree(store, runs)) {
    try {
      packs.set(run.id, evidence.forRun(run.tenantId, run, now));
    } catch {
      /* 证据包生成失败只少一个引用 */
    }
  }
  return packs;
}
