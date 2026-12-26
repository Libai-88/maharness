-- v28: generic interaction cards + persistent coding sessions/rounds (local Agent Harness P2).
-- Secret values are never stored here: secret cards persist only the vault reference and mask.

CREATE TABLE IF NOT EXISTS cards (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL DEFAULT 'default',
  kind TEXT NOT NULL,
  status TEXT NOT NULL,
  title TEXT NOT NULL,
  body TEXT,
  payload_json TEXT NOT NULL DEFAULT '{}',
  result_json TEXT,
  error TEXT,
  session_id TEXT,
  run_id TEXT,
  coding_session_id TEXT,
  idempotency_key TEXT,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  resolved_at INTEGER
);

CREATE INDEX IF NOT EXISTS idx_cards_tenant_status ON cards(tenant_id, status, created_at);
CREATE INDEX IF NOT EXISTS idx_cards_session ON cards(session_id, status);

CREATE TABLE IF NOT EXISTS coding_sessions (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL DEFAULT 'default',
  workspace_id TEXT,
  workspace_path TEXT NOT NULL,
  title TEXT NOT NULL,
  branch TEXT NOT NULL,
  worktree_path TEXT NOT NULL,
  base_branch TEXT,
  base_sha TEXT NOT NULL,
  head_sha TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'active',
  chat_session_id TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_coding_sessions_tenant ON coding_sessions(tenant_id, updated_at);

CREATE TABLE IF NOT EXISTS coding_rounds (
  id TEXT PRIMARY KEY,
  coding_session_id TEXT NOT NULL,
  tenant_id TEXT NOT NULL DEFAULT 'default',
  agent TEXT NOT NULL,
  objective TEXT NOT NULL,
  status TEXT NOT NULL,
  base_sha TEXT NOT NULL,
  head_sha TEXT,
  commit_sha TEXT,
  change_id TEXT,
  digest TEXT,
  summary TEXT,
  files_changed INTEGER NOT NULL DEFAULT 0,
  error TEXT,
  created_at INTEGER NOT NULL,
  finished_at INTEGER
);

CREATE INDEX IF NOT EXISTS idx_coding_rounds_session ON coding_rounds(coding_session_id, created_at);