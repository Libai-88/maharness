ALTER TABLE workspaces ADD COLUMN name TEXT;
ALTER TABLE sessions ADD COLUMN workspace TEXT;
UPDATE sessions SET workspace = (
  SELECT json_extract(r.record, '$.authorization.workspace') FROM runs_v2 r
  WHERE r.session_id = sessions.id AND r.tenant_id = sessions.tenant_id AND r.parent_id IS NULL AND json_valid(r.record)
  ORDER BY r.rowid DESC LIMIT 1
);
