-- v22: session full-text search (title + visible messages).
-- FTS5 content is normalized by the application (CJK characters separated by spaces);
-- this migration only creates the index and the one-time backfill marker.
CREATE VIRTUAL TABLE IF NOT EXISTS session_search USING fts5(
  session_id UNINDEXED,
  tenant_id UNINDEXED,
  workspace_id UNINDEXED,
  message_id UNINDEXED,
  kind UNINDEXED,
  preview UNINDEXED,
  content,
  tokenize = 'unicode61 remove_diacritics 2'
);

CREATE TABLE IF NOT EXISTS session_search_state (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  rebuilt_at INTEGER NOT NULL
);
