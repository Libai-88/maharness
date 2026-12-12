-- v21: 项目会话分页索引 —— 侧栏查询先按 tenant + workspace 过滤，再按 pinned/updated 排序。
-- 全量“全部工作区”查询继续使用 idx_sessions_tenant(tenant_id, updated_at DESC)。
CREATE INDEX IF NOT EXISTS idx_sessions_tenant_workspace_updated
  ON sessions(tenant_id, workspace_id, updated_at DESC);
