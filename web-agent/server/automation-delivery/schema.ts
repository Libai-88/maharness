export const AUTOMATION_DELIVERY_SCHEMA = `
  CREATE TABLE IF NOT EXISTS automation_delivery_policies_v1 (
    automation_id TEXT PRIMARY KEY,
    tenant_id TEXT NOT NULL,
    policy TEXT NOT NULL,
    updated_at INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS automation_delivery_policies_tenant ON automation_delivery_policies_v1(tenant_id);
  CREATE TABLE IF NOT EXISTS automation_delivery_proposals_v1 (
    run_id TEXT NOT NULL,
    generation INTEGER NOT NULL,
    tenant_id TEXT NOT NULL,
    automation_id TEXT NOT NULL,
    occurrence_id TEXT NOT NULL,
    intent TEXT NOT NULL,
    reason TEXT,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    PRIMARY KEY(run_id, generation)
  );
  CREATE INDEX IF NOT EXISTS automation_delivery_proposals_occurrence ON automation_delivery_proposals_v1(occurrence_id);
  CREATE TABLE IF NOT EXISTS automation_delivery_receipts_v1 (
    id TEXT PRIMARY KEY,
    tenant_id TEXT NOT NULL,
    automation_id TEXT NOT NULL,
    occurrence_id TEXT NOT NULL,
    run_id TEXT NOT NULL,
    generation INTEGER NOT NULL,
    policy TEXT NOT NULL,
    state TEXT NOT NULL,
    reason TEXT,
    decided_by TEXT NOT NULL,
    proposal_json TEXT,
    decision_usage_json TEXT,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    read_at INTEGER,
    UNIQUE(occurrence_id, run_id, generation)
  );
  CREATE INDEX IF NOT EXISTS automation_delivery_receipts_unread
    ON automation_delivery_receipts_v1(tenant_id, state, read_at, created_at DESC);
  CREATE INDEX IF NOT EXISTS automation_delivery_receipts_automation
    ON automation_delivery_receipts_v1(tenant_id, automation_id, created_at DESC);
`;

export const AUTOMATION_POLICY_JOIN = 'LEFT JOIN automation_delivery_policies_v1 p ON p.automation_id = a.id';
export const AUTOMATION_POLICY_SELECT = `SELECT a.*, COALESCE(p.policy, 'inherit') AS delivery_policy FROM automations_v3 a ${AUTOMATION_POLICY_JOIN}`;
