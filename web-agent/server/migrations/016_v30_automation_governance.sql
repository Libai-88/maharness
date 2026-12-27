-- v30: automation overlap policy, failure alert aggregation with ack/resolve & policy, idempotency keys.
ALTER TABLE automations_v3 ADD COLUMN overlap_policy TEXT NOT NULL DEFAULT 'skip';

CREATE TABLE IF NOT EXISTS automation_alerts_v1 (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  automation_id TEXT NOT NULL,
  status TEXT NOT NULL,
  severity TEXT NOT NULL,
  occurrence_count INTEGER NOT NULL DEFAULT 1,
  first_seen_at INTEGER NOT NULL,
  last_seen_at INTEGER NOT NULL,
  acknowledged_at INTEGER,
  resolved_at INTEGER,
  resolution_note TEXT,
  last_occurrence_id TEXT,
  last_run_id TEXT,
  message TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS automation_alerts_v1_active
  ON automation_alerts_v1(tenant_id, status, last_seen_at DESC);
CREATE INDEX IF NOT EXISTS automation_alerts_v1_automation
  ON automation_alerts_v1(tenant_id, automation_id, status);

CREATE TABLE IF NOT EXISTS automation_alert_policies_v1 (
  tenant_id TEXT PRIMARY KEY,
  critical_threshold INTEGER NOT NULL DEFAULT 3,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS automation_idempotency_v1 (
  tenant_id TEXT NOT NULL,
  key TEXT NOT NULL,
  fingerprint TEXT NOT NULL,
  status_code INTEGER NOT NULL,
  response_json TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (tenant_id, key)
);
CREATE INDEX IF NOT EXISTS automation_idempotency_v1_created
  ON automation_idempotency_v1(tenant_id, created_at);