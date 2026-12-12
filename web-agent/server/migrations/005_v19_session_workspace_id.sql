-- v19: sessions.workspace_id —— 项目身份从路径字符串改为稳定的 workspaces.id
-- 保留 sessions.workspace 作为兼容列（旧客户端/旧 run 记录仍可读）；
-- 回填同时覆盖 default 租户（路径相等）与团队租户（<project>/.tenants/<tenant>）。
ALTER TABLE sessions ADD COLUMN workspace_id TEXT;

CREATE INDEX IF NOT EXISTS sessions_workspace_id ON sessions(workspace_id);

UPDATE sessions
SET workspace_id = (
  SELECT w.id
  FROM workspaces w
  WHERE replace(w.path, char(92), '/') = replace(sessions.workspace, char(92), '/')
     OR replace(sessions.workspace, char(92), '/') LIKE replace(w.path, char(92), '/') || '/.tenants/%'
  ORDER BY length(w.path) DESC
  LIMIT 1
)
WHERE workspace IS NOT NULL;
