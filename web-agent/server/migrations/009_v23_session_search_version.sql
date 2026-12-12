-- v23: version the full-text index so tokenizer/normalization changes can
-- trigger a one-time rebuild instead of relying only on the first-run marker.
ALTER TABLE session_search_state ADD COLUMN index_version INTEGER NOT NULL DEFAULT 1;
