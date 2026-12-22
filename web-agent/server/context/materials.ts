import { createHash } from 'node:crypto';
import { existsSync, readFileSync, statSync } from 'node:fs';
import type { EvidenceOpenRisk, EvidenceReference } from '../../contracts/api';
import type { Material } from '../../kernel/material';
import type { RunRecord } from '../../kernel/run';
import { isDeniedReadPath, resolveInSandbox } from '../../kernel/sandbox';

const MAX_MATERIAL_HASH_BYTES = 64 * 1024 * 1024;
const HASH_VERSION = /^[a-f0-9]{64}$/i;

export interface MaterialInvalidation {
  ref: string;
  code: 'MATERIAL_MISSING' | 'MATERIAL_CHANGED' | 'MATERIAL_DENIED';
  reason: string;
}

export interface MaterialItem {
  material: Material;
  ref: string;
  freshness: EvidenceReference['freshness'];
  invalidation?: MaterialInvalidation;
}

export interface MaterialInspection {
  items: MaterialItem[];
  refs: EvidenceReference[];
  risks: EvidenceOpenRisk[];
  unverified: string[];
  invalidated: MaterialInvalidation[];
  stale: boolean;
  signature: string;
}

interface Inspection {
  freshness: EvidenceReference['freshness'];
  invalidation?: MaterialInvalidation;
  risk?: EvidenceOpenRisk;
  unverified?: string;
}

function inspectMaterial(material: Material, run: RunRecord, budget: { remaining: number }): Inspection {
  const ref = `material:${material.id}@${material.version}`;
  const missing = (reason: string): Inspection => ({
    freshness: 'stale',
    invalidation: { ref, code: 'MATERIAL_MISSING', reason },
    risk: { code: 'MATERIAL_MISSING', summary: reason, severity: 'high', tag: 'material_mutation' },
    unverified: reason,
  });
  const workspace = material.workspace || run.authorization.workspace;
  let file: string;
  try {
    file = resolveInSandbox(workspace, material.path);
  } catch {
    return missing(`资料路径不可读：${material.path}`);
  }
  if (isDeniedReadPath(file, workspace, run.authorization.projectRoot)) {
    const reason = `资料路径受保护：${material.path}`;
    return {
      freshness: 'stale',
      invalidation: { ref, code: 'MATERIAL_DENIED', reason },
      risk: { code: 'MATERIAL_DENIED', summary: reason, severity: 'high', tag: 'security_sensitive' },
      unverified: reason,
    };
  }
  if (!existsSync(file)) return missing(`资料文件不存在：${material.path}`);
  const stat = statSync(file);
  if (!stat.isFile()) return missing(`资料不是普通文件：${material.path}`);
  if (!HASH_VERSION.test(material.version)) {
    return { freshness: 'unknown', unverified: `资料缺少可校验版本：${material.path}` };
  }
  if (stat.size > budget.remaining) return { freshness: 'unknown' };
  const actual = createHash('sha256').update(readFileSync(file)).digest('hex');
  budget.remaining -= stat.size;
  if (actual === material.version.toLowerCase()) return { freshness: 'fresh' };
  const reason = `资料文件在附加后被修改：${material.path}`;
  return {
    freshness: 'stale',
    invalidation: { ref, code: 'MATERIAL_CHANGED', reason },
    risk: { code: 'MATERIAL_CHANGED', summary: reason, severity: 'high', tag: 'material_mutation' },
    unverified: reason,
  };
}

export function inspectMaterials(run: RunRecord): MaterialInspection {
  const budget = { remaining: MAX_MATERIAL_HASH_BYTES };
  const items: MaterialItem[] = [];
  const refs: EvidenceReference[] = [];
  const risks: EvidenceOpenRisk[] = [];
  const unverified: string[] = [];
  const invalidated: MaterialInvalidation[] = [];
  let stale = false;
  for (const material of (run.materials ?? []).slice(0, 10)) {
    const result = inspectMaterial(material, run, budget);
    const ref = `material:${material.id}@${material.version}`;
    items.push({ material, ref, freshness: result.freshness, ...(result.invalidation ? { invalidation: result.invalidation } : {}) });
    refs.push({
      id: `material:${material.id}`,
      kind: 'material',
      label: material.name,
      locator: material.path,
      version: material.version,
      hash: material.version,
      freshness: result.freshness,
    });
    if (result.invalidation) {
      stale = true;
      invalidated.push(result.invalidation);
    }
    if (result.risk) risks.push(result.risk);
    if (result.unverified) unverified.push(result.unverified);
  }
  const signature = createHash('sha256')
    .update(
      JSON.stringify({
        refs: refs.map((ref) => [ref.id, ref.locator, ref.version ?? null, ref.freshness]),
        risks: risks.map((risk) => [risk.code, risk.summary]),
        unverified,
      }),
    )
    .digest('hex');
  return { items, refs, risks, unverified, invalidated, stale, signature };
}
