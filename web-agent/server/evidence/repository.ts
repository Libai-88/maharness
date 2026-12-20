import type Database from 'better-sqlite3';
import type { EvidenceRiskAcceptance, RunEvidencePack } from '../../contracts/api';

interface PackRow {
  status: string;
  pack_json: string;
  superseded_at: number | null;
  version: number;
}

interface AcceptanceRow {
  id: string;
  subject_key: string;
  scope: string;
  remaining_risk: string;
  accepted_by: string;
  accepted_at: number;
}

function parsePack(row: PackRow): RunEvidencePack {
  const pack = JSON.parse(row.pack_json) as RunEvidencePack;
  if (row.superseded_at === null) return pack;
  return { ...pack, status: 'superseded', supersededAt: row.superseded_at };
}

function parseAcceptance(row: AcceptanceRow): EvidenceRiskAcceptance {
  return {
    id: row.id,
    subjectKey: row.subject_key,
    scope: row.scope,
    remainingRisk: row.remaining_risk,
    acceptedBy: row.accepted_by,
    acceptedAt: row.accepted_at,
  };
}

export class EvidenceRepository {
  constructor(private readonly db: Database.Database) {}

  latest(tenantId: string, subjectKey: string): RunEvidencePack | undefined {
    const row = this.db
      .prepare(
        'SELECT pack_json, status, superseded_at, version FROM evidence_packs_v1 WHERE tenant_id=? AND subject_key=? AND superseded_at IS NULL ORDER BY version DESC LIMIT 1',
      )
      .get(tenantId, subjectKey) as PackRow | undefined;
    return row ? parsePack(row) : undefined;
  }

  list(tenantId: string, subjectKey: string): RunEvidencePack[] {
    const rows = this.db
      .prepare(
        'SELECT pack_json, status, superseded_at, version FROM evidence_packs_v1 WHERE tenant_id=? AND subject_key=? ORDER BY version DESC',
      )
      .all(tenantId, subjectKey) as PackRow[];
    return rows.map(parsePack);
  }

  acceptances(tenantId: string, subjectKey: string): EvidenceRiskAcceptance[] {
    const rows = this.db
      .prepare(
        'SELECT id, subject_key, scope, remaining_risk, accepted_by, accepted_at FROM evidence_risk_acceptances_v1 WHERE tenant_id=? AND subject_key=? ORDER BY accepted_at, id',
      )
      .all(tenantId, subjectKey) as AcceptanceRow[];
    return rows.map(parseAcceptance);
  }

  addAcceptance(tenantId: string, record: EvidenceRiskAcceptance): void {
    this.db
      .prepare(
        'INSERT INTO evidence_risk_acceptances_v1 (id, tenant_id, subject_key, scope, remaining_risk, accepted_by, accepted_at) VALUES (?,?,?,?,?,?,?)',
      )
      .run(record.id, tenantId, record.subjectKey, record.scope, record.remainingRisk, record.acceptedBy, record.acceptedAt);
  }

  /** 旧包保留审计并标记 superseded，新版本成为当前包。 */
  saveVersion(tenantId: string, subjectKey: string, pack: RunEvidencePack): void {
    const save = this.db.transaction(() => {
      this.db
        .prepare('UPDATE evidence_packs_v1 SET superseded_at=? WHERE tenant_id=? AND subject_key=? AND superseded_at IS NULL')
        .run(pack.generatedAt, tenantId, subjectKey);
      this.db
        .prepare(
          'INSERT INTO evidence_packs_v1 (id, tenant_id, subject_key, run_id, change_id, version, status, source_version, pack_json, created_at, superseded_at) VALUES (?,?,?,?,?,?,?,?,?,?,NULL)',
        )
        .run(
          pack.id,
          tenantId,
          subjectKey,
          pack.runId ?? null,
          pack.changeId ?? null,
          pack.version,
          pack.status,
          pack.sourceVersion,
          JSON.stringify(pack),
          pack.generatedAt,
        );
    });
    save();
  }
}
