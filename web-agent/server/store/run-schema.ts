/** run 运行态与账本 SQLite DDL（从 run-store.ts 外迁，Wave 6.6）。 */

export const RUN_SCHEMA = `
  CREATE TABLE IF NOT EXISTS run_plugins_v2 (run_id TEXT PRIMARY KEY, bindings TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS workspace_plugins_v2 (tenant_id TEXT NOT NULL, workspace TEXT NOT NULL, plugin_id TEXT NOT NULL, binding TEXT NOT NULL, PRIMARY KEY(tenant_id,workspace,plugin_id));
  CREATE TABLE IF NOT EXISTS plugin_development_v2 (tenant_id TEXT NOT NULL, workspace TEXT NOT NULL, grant_json TEXT NOT NULL, PRIMARY KEY(tenant_id,workspace));
  CREATE TABLE IF NOT EXISTS run_model_calls_v2 (
    id TEXT PRIMARY KEY, run_id TEXT NOT NULL, record TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS run_model_calls_owner ON run_model_calls_v2(run_id);

  CREATE TABLE IF NOT EXISTS run_artifacts_v2 (
    id TEXT PRIMARY KEY, run_id TEXT NOT NULL, ref TEXT NOT NULL, record TEXT NOT NULL,
    UNIQUE(run_id,ref)
  );
  CREATE TABLE IF NOT EXISTS model_tool_checks_v2 (
    provider_id TEXT NOT NULL, model TEXT NOT NULL, record TEXT NOT NULL,
    PRIMARY KEY(provider_id,model)
  );
  CREATE TABLE IF NOT EXISTS run_history_v2 (
    run_id TEXT NOT NULL, message_id TEXT NOT NULL, message TEXT NOT NULL,
    PRIMARY KEY(run_id,message_id)
  );
  CREATE TABLE IF NOT EXISTS run_model_inputs_v2 (
    id TEXT PRIMARY KEY, run_id TEXT NOT NULL, turn INTEGER NOT NULL, created_at INTEGER NOT NULL, input TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS run_budget_reservations_v2 (
    run_id TEXT PRIMARY KEY, parent_id TEXT NOT NULL, amount REAL NOT NULL
  );
  CREATE TABLE IF NOT EXISTS run_token_reservations_v2 (
    run_id TEXT PRIMARY KEY, parent_id TEXT NOT NULL, amount INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS run_tool_calls_v2 (
    run_id TEXT NOT NULL, call_id TEXT NOT NULL, name TEXT NOT NULL, args_summary TEXT NOT NULL,
    status TEXT NOT NULL, started_at INTEGER NOT NULL, finished_at INTEGER, result TEXT,
    tool_version TEXT, side_effect TEXT, side_effect_outcome TEXT,
    PRIMARY KEY(run_id,call_id)
  );
  CREATE TABLE IF NOT EXISTS runs_v2 (
    id TEXT PRIMARY KEY, session_id TEXT NOT NULL, tenant_id TEXT NOT NULL,
    parent_id TEXT, status TEXT NOT NULL, record TEXT NOT NULL, request_key TEXT,
    UNIQUE(tenant_id, session_id, request_key)
  );
  CREATE UNIQUE INDEX IF NOT EXISTS runs_v2_session_active ON runs_v2(session_id)
    WHERE parent_id IS NULL AND status IN ('queued','running','waiting_approval','stopping');
  CREATE INDEX IF NOT EXISTS runs_v2_tenant ON runs_v2(tenant_id);
  CREATE TABLE IF NOT EXISTS run_events_v2 (
    run_id TEXT NOT NULL, seq INTEGER NOT NULL, type TEXT NOT NULL, data TEXT NOT NULL,
    created_at INTEGER NOT NULL, PRIMARY KEY(run_id,seq)
  );
  CREATE TABLE IF NOT EXISTS run_checkpoints_v2 (run_id TEXT PRIMARY KEY, data TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS run_messages_v2 (
    id TEXT PRIMARY KEY, run_id TEXT NOT NULL, content TEXT NOT NULL, delivered INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL, request_key TEXT, UNIQUE(run_id,request_key)
  );
  CREATE TABLE IF NOT EXISTS workspace_permissions_v2 (
    tenant_id TEXT NOT NULL, workspace TEXT NOT NULL, profile TEXT NOT NULL, revision INTEGER NOT NULL,
    PRIMARY KEY(tenant_id,workspace)
  );
`;

export interface RunArtifact {
  id: string;
  runId: string;
  callId: string;
  kind: string;
  label: string;
  ref: string;
  createdAt: number;
  metadata?: {
    version?: string;
    format?: string;
    sources?: unknown[];
    status?: 'draft' | 'final';
    draftId?: string;
    draftVersion?: string;
    previousVersion?: string;
    count?: number;
    appliedBlockIds?: string[];
    skipped?: { blockId: string; reason: string }[];
  };
}
