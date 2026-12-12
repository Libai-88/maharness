-- v20: workspaces 身份完整性
-- 1) 合并路径等价（Windows 大小写 / 分隔符 / 尾斜杠）的重复登记，保留最早一行；
-- 2) 把引用重复行的 sessions.workspace_id 迁到保留行；
-- 3) 建立表达式唯一索引，后续由数据库兜底。

CREATE TEMP TABLE workspace_dedup AS
SELECT
  w.id,
  w.key,
  (
    SELECT w2.id
    FROM workspaces w2
    WHERE lower(rtrim(replace(w2.path, char(92), '/'), '/')) = w.key
    ORDER BY w2.created_at ASC, w2.rowid ASC
    LIMIT 1
  ) AS keep_id
FROM (
  SELECT id, lower(rtrim(replace(path, char(92), '/'), '/')) AS key
  FROM workspaces
) AS w;

UPDATE sessions
SET workspace_id = (
  SELECT d.keep_id
  FROM workspace_dedup d
  WHERE d.id = sessions.workspace_id
)
WHERE workspace_id IN (
  SELECT id FROM workspace_dedup WHERE id <> keep_id
);

DELETE FROM workspaces
WHERE id IN (
  SELECT id FROM workspace_dedup WHERE id <> keep_id
);

DROP TABLE workspace_dedup;

CREATE UNIQUE INDEX IF NOT EXISTS idx_workspaces_path_key
ON workspaces (lower(rtrim(replace(path, char(92), '/'), '/')));
