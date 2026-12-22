import { createHash } from 'node:crypto';
import { existsSync, readFileSync, statSync } from 'node:fs';
import type { EvidenceOpenRisk, EvidenceReference } from '../../contracts/api';
import type { RunRecord } from '../../kernel/run';
import { isDeniedReadPath, resolveInSandbox } from '../../kernel/sandbox';
import type { RunArtifact } from '../run-store';

const HASH_VERSION = /^[a-f0-9]{64}$/i;
const MAX_HASH_BYTES = 64 * 1024 * 1024;

export interface ArtifactFreshness {
  refs: EvidenceReference[];
  risks: EvidenceOpenRisk[];
  unverified: string[];
  invalidated: { ref: string; code: string; reason: string }[];
  stale: boolean;
  signature: string;
}

interface Inspection {
  freshness: EvidenceReference['freshness'];
  risk?: EvidenceOpenRisk;
  unverified?: string;
  stale: boolean;
}

interface Budget {
  remaining: number;
}

function artifactRef(artifact: RunArtifact, freshness: EvidenceReference['freshness']): EvidenceReference {
  return {
    id: `artifact:${artifact.id}`,
    kind: 'artifact',
    label: artifact.label,
    locator: artifact.ref,
    ...(artifact.metadata?.version ? { version: artifact.metadata.version } : {}),
    freshness,
  };
}

function missing(artifact: RunArtifact, readable = '不存在'): Inspection {
  return {
    freshness: 'stale',
    stale: true,
    unverified: `交付产物${readable}：${artifact.ref}`,
    risk: { code: 'ARTIFACT_MISSING', summary: `交付产物${readable}：${artifact.ref}`, severity: 'high', tag: 'unknown' },
  };
}

function changed(artifact: RunArtifact): Inspection {
  return {
    freshness: 'stale',
    stale: true,
    unverified: `交付产物在交付后被修改：${artifact.ref}`,
    risk: {
      code: 'ARTIFACT_CHANGED',
      summary: `交付产物在交付后被修改：${artifact.ref}`,
      severity: 'high',
      tag: 'material_mutation',
    },
  };
}

function denied(artifact: RunArtifact): Inspection {
  const reason = `交付产物路径受保护：${artifact.ref}`;
  return {
    freshness: 'stale',
    stale: true,
    unverified: reason,
    risk: { code: 'ARTIFACT_DENIED', summary: reason, severity: 'high', tag: 'security_sensitive' },
  };
}

function inspectFile(run: RunRecord, artifact: RunArtifact, budget: Budget): Inspection {
  let file: string;
  try {
    file = resolveInSandbox(run.authorization.workspace, artifact.ref);
  } catch {
    return missing(artifact, '路径不可读');
  }
  if (isDeniedReadPath(file, run.authorization.workspace, run.authorization.projectRoot)) return denied(artifact);
  if (!existsSync(file)) return missing(artifact);
  const stat = statSync(file);
  if (!stat.isFile()) return missing(artifact, '不是普通文件');
  const version = artifact.metadata?.version;
  if (!version) return { freshness: 'unknown', stale: false };
  if (!HASH_VERSION.test(version)) return { freshness: 'unknown', stale: false };
  if (stat.size > budget.remaining) return { freshness: 'unknown', stale: false };
  const actual = createHash('sha256').update(readFileSync(file)).digest('hex');
  budget.remaining -= stat.size;
  return actual === version.toLowerCase() ? { freshness: 'fresh', stale: false } : changed(artifact);
}

function inspectArtifact(run: RunRecord, artifact: RunArtifact, budget: Budget): Inspection {
  if (artifact.kind !== 'file' || !artifact.ref) return { freshness: 'unknown', stale: false };
  return inspectFile(run, artifact, budget);
}

export function inspectArtifacts(run: RunRecord, artifacts: RunArtifact[]): ArtifactFreshness {
  const refs: EvidenceReference[] = [];
  const risks: EvidenceOpenRisk[] = [];
  const unverified: string[] = [];
  const invalidated: ArtifactFreshness['invalidated'] = [];
  const budget: Budget = { remaining: MAX_HASH_BYTES };
  let stale = false;
  for (const artifact of artifacts.slice(0, 50)) {
    const result = inspectArtifact(run, artifact, budget);
    const ref = artifactRef(artifact, result.freshness);
    refs.push(ref);
    if (result.stale) stale = true;
    if (result.risk) {
      risks.push(result.risk);
      invalidated.push({ ref: ref.id, code: result.risk.code, reason: result.risk.summary });
    }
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
  return { refs, risks, unverified, invalidated, stale, signature };
}
