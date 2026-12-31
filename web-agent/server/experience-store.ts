import type Database from 'better-sqlite3';
import type { FindingStatus, AIUserReview, ExperienceFinding, ReviewAudit, ExperienceRegressionCase } from './store/experience-types';
export type {
  ReviewStatus,
  ReviewPath,
  ReviewVerdict,
  FindingStatus,
  FindingSeverity,
  FactAnomaly,
  FactRun,
  FactLedger,
  ReviewEvidenceRef,
  EvidenceSlice,
  EvidenceRequest,
  ReviewDimensionScore,
  ReviewObservation,
  ReviewSuggestion,
  ReviewBudget,
  AIUserReview,
  ExperienceFinding,
  ReviewAudit,
  AIUserReviewRequest,
  AIUserReviewEstimate,
  AIUserReviewSummary,
  ExperienceRegressionCase,
} from './store/experience-types';

export { REVIEW_RUBRIC_VERSION } from './review-rubric';

export const EXPERIENCE_SCHEMA = `
  CREATE TABLE IF NOT EXISTS experience_reviews_v1 (
    id TEXT PRIMARY KEY,
    tenant_id TEXT NOT NULL,
    status TEXT NOT NULL,
    request_key TEXT,
    run_ids TEXT NOT NULL,
    record TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    UNIQUE(tenant_id, request_key)
  );
  CREATE INDEX IF NOT EXISTS experience_reviews_tenant
    ON experience_reviews_v1(tenant_id, updated_at DESC);
  CREATE INDEX IF NOT EXISTS experience_reviews_status
    ON experience_reviews_v1(tenant_id, status, updated_at DESC);

  CREATE TABLE IF NOT EXISTS experience_findings_v1 (
    id TEXT PRIMARY KEY,
    tenant_id TEXT NOT NULL,
    review_id TEXT NOT NULL,
    fingerprint TEXT NOT NULL,
    status TEXT NOT NULL,
    record TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS experience_findings_tenant
    ON experience_findings_v1(tenant_id, status, updated_at DESC);
  CREATE UNIQUE INDEX IF NOT EXISTS experience_findings_fingerprint
    ON experience_findings_v1(tenant_id, fingerprint);

  CREATE TABLE IF NOT EXISTS experience_audits_v1 (
    id TEXT PRIMARY KEY,
    tenant_id TEXT NOT NULL,
    review_id TEXT NOT NULL,
    record TEXT NOT NULL,
    created_at INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS experience_audits_review
    ON experience_audits_v1(tenant_id, review_id, created_at DESC);

  CREATE TABLE IF NOT EXISTS experience_regressions_v1 (
    id TEXT PRIMARY KEY,
    tenant_id TEXT NOT NULL,
    finding_id TEXT NOT NULL,
    record TEXT NOT NULL,
    created_at INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS experience_regressions_finding
    ON experience_regressions_v1(tenant_id, finding_id, created_at DESC);
`;

interface ReviewRow {
  record: string;
}

export class ExperienceRepository {
  constructor(private readonly db: Database.Database) {}

  putReview(record: AIUserReview, requestKey?: string): void {
    this.db
      .prepare(`
      INSERT INTO experience_reviews_v1(id,tenant_id,status,request_key,run_ids,record,created_at,updated_at)
      VALUES(?,?,?,?,?,?,?,?)
      ON CONFLICT(id) DO UPDATE SET
        status=excluded.status,
        run_ids=excluded.run_ids,
        record=excluded.record,
        updated_at=excluded.updated_at
    `)
      .run(
        record.id,
        record.tenantId,
        record.status,
        requestKey ?? record.requestKey ?? null,
        JSON.stringify(record.sourceRunIds),
        JSON.stringify(record),
        record.createdAt,
        record.updatedAt,
      );
  }

  review(id: string, tenantId: string): AIUserReview | undefined {
    const row = this.db.prepare('SELECT record FROM experience_reviews_v1 WHERE id=? AND tenant_id=?').get(id, tenantId) as
      | ReviewRow
      | undefined;
    return row ? (JSON.parse(row.record) as AIUserReview) : undefined;
  }

  reviewByRequestKey(tenantId: string, requestKey: string): AIUserReview | undefined {
    const row = this.db.prepare('SELECT record FROM experience_reviews_v1 WHERE tenant_id=? AND request_key=?').get(tenantId, requestKey) as
      | ReviewRow
      | undefined;
    return row ? (JSON.parse(row.record) as AIUserReview) : undefined;
  }

  listReviews(tenantId: string, limit = 100, runId?: string): AIUserReview[] {
    const cap = Math.max(1, Math.min(500, Math.floor(limit)));
    const rows = runId
      ? this.db
          .prepare(`SELECT record FROM experience_reviews_v1
          WHERE tenant_id=? AND EXISTS (
            SELECT 1 FROM json_each(experience_reviews_v1.run_ids) WHERE value=?
          ) ORDER BY updated_at DESC LIMIT ?`)
          .all(tenantId, runId, cap)
      : this.db.prepare('SELECT record FROM experience_reviews_v1 WHERE tenant_id=? ORDER BY updated_at DESC LIMIT ?').all(tenantId, cap);
    return (rows as ReviewRow[]).map((row) => JSON.parse(row.record) as AIUserReview);
  }

  interruptRunning(): void {
    const rows = this.db.prepare("SELECT record FROM experience_reviews_v1 WHERE status IN ('queued','running')").all() as ReviewRow[];
    for (const row of rows) {
      const review = JSON.parse(row.record) as AIUserReview;
      review.status = 'failed';
      review.error = '服务重启，复盘任务已中断';
      review.updatedAt = Date.now();
      this.putReview(review, review.requestKey);
    }
  }

  putFinding(record: ExperienceFinding): void {
    this.db
      .prepare(`
      INSERT INTO experience_findings_v1(id,tenant_id,review_id,fingerprint,status,record,created_at,updated_at)
      VALUES(?,?,?,?,?,?,?,?)
      ON CONFLICT(id) DO UPDATE SET
        status=excluded.status, record=excluded.record, updated_at=excluded.updated_at
    `)
      .run(
        record.id,
        record.tenantId,
        record.reviewId,
        record.fingerprint,
        record.status,
        JSON.stringify(record),
        record.createdAt,
        record.updatedAt,
      );
  }

  finding(id: string, tenantId: string): ExperienceFinding | undefined {
    const row = this.db.prepare('SELECT record FROM experience_findings_v1 WHERE id=? AND tenant_id=?').get(id, tenantId) as
      | ReviewRow
      | undefined;
    return row ? (JSON.parse(row.record) as ExperienceFinding) : undefined;
  }

  findings(tenantId: string, fingerprint?: string, limit = 100): ExperienceFinding[] {
    const cap = Math.max(1, Math.min(500, Math.floor(limit)));
    const rows = fingerprint
      ? this.db
          .prepare('SELECT record FROM experience_findings_v1 WHERE tenant_id=? AND fingerprint=? ORDER BY updated_at DESC LIMIT ?')
          .all(tenantId, fingerprint, cap)
      : this.db.prepare('SELECT record FROM experience_findings_v1 WHERE tenant_id=? ORDER BY updated_at DESC LIMIT ?').all(tenantId, cap);
    return (rows as ReviewRow[]).map((row) => JSON.parse(row.record) as ExperienceFinding);
  }

  findingsByStatus(tenantId: string, status: FindingStatus, limit = 100): ExperienceFinding[] {
    const cap = Math.max(1, Math.min(500, Math.floor(limit)));
    const rows = this.db
      .prepare('SELECT record FROM experience_findings_v1 WHERE tenant_id=? AND status=? ORDER BY updated_at DESC LIMIT ?')
      .all(tenantId, status, cap) as ReviewRow[];
    return rows.map((row) => JSON.parse(row.record) as ExperienceFinding);
  }

  findingByFingerprint(tenantId: string, fingerprint: string): ExperienceFinding | undefined {
    const row = this.db
      .prepare('SELECT record FROM experience_findings_v1 WHERE tenant_id=? AND fingerprint=? ORDER BY created_at ASC LIMIT 1')
      .get(tenantId, fingerprint) as ReviewRow | undefined;
    return row ? (JSON.parse(row.record) as ExperienceFinding) : undefined;
  }

  putAudit(record: ReviewAudit): void {
    this.db
      .prepare(`
      INSERT OR REPLACE INTO experience_audits_v1(id,tenant_id,review_id,record,created_at)
      VALUES(?,?,?,?,?)
    `)
      .run(record.id, record.tenantId, record.reviewId, JSON.stringify(record), record.createdAt);
  }

  audits(reviewId: string, tenantId: string): ReviewAudit[] {
    const rows = this.db
      .prepare('SELECT record FROM experience_audits_v1 WHERE review_id=? AND tenant_id=? ORDER BY created_at DESC')
      .all(reviewId, tenantId) as ReviewRow[];
    return rows.map((row) => JSON.parse(row.record) as ReviewAudit);
  }

  putRegression(record: ExperienceRegressionCase): void {
    this.db
      .prepare(`
      INSERT INTO experience_regressions_v1(id,tenant_id,finding_id,record,created_at)
      VALUES(?,?,?,?,?)
      ON CONFLICT(id) DO UPDATE SET record=excluded.record
    `)
      .run(record.id, record.tenantId, record.findingId, JSON.stringify(record), record.createdAt);
  }

  regressions(findingId: string, tenantId: string): ExperienceRegressionCase[] {
    const rows = this.db
      .prepare('SELECT record FROM experience_regressions_v1 WHERE finding_id=? AND tenant_id=? ORDER BY created_at DESC')
      .all(findingId, tenantId) as ReviewRow[];
    return rows.map((row) => JSON.parse(row.record) as ExperienceRegressionCase);
  }

  transaction<T>(work: () => T): T {
    return this.db.transaction(work)();
  }
}
