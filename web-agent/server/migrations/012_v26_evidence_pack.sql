-- v26: 交付证据包快照与风险接受记录（与安全放行分离）。
CREATE TABLE IF NOT EXISTS evidence_packs_v1 (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  subject_key TEXT NOT NULL,
  run_id TEXT,
  change_id TEXT,
  version INTEGER NOT NULL,
  status TEXT NOT NULL,
  source_version TEXT NOT NULL,
  pack_json TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  superseded_at INTEGER,
  UNIQUE(tenant_id, subject_key, version)
);
CREATE INDEX IF NOT EXISTS evidence_packs_subject
  ON evidence_packs_v1(tenant_id, subject_key, version DESC);

CREATE TABLE IF NOT EXISTS evidence_risk_acceptances_v1 (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  subject_key TEXT NOT NULL,
  scope TEXT NOT NULL,
  remaining_risk TEXT NOT NULL,
  accepted_by TEXT NOT NULL,
  accepted_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS evidence_risk_acceptances_subject
  ON evidence_risk_acceptances_v1(tenant_id, subject_key, accepted_at);