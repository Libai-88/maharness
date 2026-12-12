-- v24: 会话列表排序索引。
-- 列表 SQL 统一按 pinned DESC, updated_at DESC, id DESC 排序；
-- 旧索引只覆盖 updated_at，SQLite 仍需临时 B-Tree 排序，故由本迁移替换。
DROP INDEX IF EXISTS idx_sessions_tenant;
DROP INDEX IF EXISTS idx_sessions_tenant_workspace_updated;
CREATE INDEX IF NOT EXISTS idx_sessions_tenant_order
  ON sessions(tenant_id, pinned DESC, updated_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS idx_sessions_tenant_workspace_order
  ON sessions(tenant_id, workspace_id, pinned DESC, updated_at DESC, id DESC);
