-- v29: automation resilience — failure retries with exponential backoff, configurable misfire grace, and per-occurrence retry state.
-- Tables are rebuilt instead of ALTER TABLE ADD COLUMN so replaying this migration against a
-- baseline that already carries these columns (fresh installs) and against v28 databases alike is safe.

CREATE TABLE automations_v3_v29 (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  workspace TEXT NOT NULL,
  name TEXT NOT NULL,
  prompt TEXT NOT NULL,
  trigger_json TEXT NOT NULL,
  state TEXT NOT NULL,
  approval TEXT NOT NULL,
  created_by TEXT NOT NULL,
  execution_session_id TEXT,
  provider_id TEXT,
  model TEXT,
  budget_usd REAL,
  budget_policy TEXT,
  materials_json TEXT NOT NULL DEFAULT '[]',
  item_id TEXT,
  source_session_id TEXT,
  next_due_at INTEGER,
  last_triggered_at INTEGER,
  trigger_value TEXT,
  trigger_etag TEXT,
  trigger_last_modified TEXT,
  trigger_checked_at INTEGER,
  trigger_error TEXT,
  retry_max_attempts INTEGER NOT NULL DEFAULT 1,
  retry_backoff_ms INTEGER NOT NULL DEFAULT 60000,
  retry_backoff_multiplier REAL NOT NULL DEFAULT 2,
  misfire_grace_ms INTEGER NOT NULL DEFAULT 86400000,
  revision INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

INSERT INTO automations_v3_v29
  (id,tenant_id,workspace,name,prompt,trigger_json,state,approval,created_by,execution_session_id,provider_id,model,
   budget_usd,budget_policy,materials_json,item_id,source_session_id,next_due_at,last_triggered_at,trigger_value,
   trigger_etag,trigger_last_modified,trigger_checked_at,trigger_error,revision,created_at,updated_at)
SELECT id,tenant_id,workspace,name,prompt,trigger_json,state,approval,created_by,execution_session_id,provider_id,model,
   budget_usd,budget_policy,materials_json,item_id,source_session_id,next_due_at,last_triggered_at,trigger_value,
   trigger_etag,trigger_last_modified,trigger_checked_at,trigger_error,revision,created_at,updated_at
FROM automations_v3;
DROP TABLE automations_v3;
ALTER TABLE automations_v3_v29 RENAME TO automations_v3;
CREATE INDEX IF NOT EXISTS automations_v3_tenant ON automations_v3(tenant_id, updated_at DESC);
CREATE INDEX IF NOT EXISTS automations_v3_due ON automations_v3(state, approval, next_due_at);

CREATE TABLE automation_occurrences_v3_v29 (
  id TEXT PRIMARY KEY,
  automation_id TEXT NOT NULL,
  tenant_id TEXT NOT NULL,
  occurrence_key TEXT NOT NULL,
  due_at INTEGER NOT NULL,
  state TEXT NOT NULL,
  reason TEXT,
  run_id TEXT,
  attempts INTEGER NOT NULL DEFAULT 1,
  next_retry_at INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  UNIQUE(automation_id, occurrence_key)
);

INSERT INTO automation_occurrences_v3_v29
  (id,automation_id,tenant_id,occurrence_key,due_at,state,reason,run_id,created_at,updated_at)
SELECT id,automation_id,tenant_id,occurrence_key,due_at,state,reason,run_id,created_at,updated_at
FROM automation_occurrences_v3;
DROP TABLE automation_occurrences_v3;
ALTER TABLE automation_occurrences_v3_v29 RENAME TO automation_occurrences_v3;
CREATE INDEX IF NOT EXISTS automation_occurrences_v3_list ON automation_occurrences_v3(tenant_id, created_at DESC);
CREATE INDEX IF NOT EXISTS automation_occurrences_v3_retry ON automation_occurrences_v3(state, next_retry_at);