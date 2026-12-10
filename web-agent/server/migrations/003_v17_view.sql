-- v17: one optional generative UI view per assistant message.
-- The payload is validated by core/present/validate.ts before it is written;
-- the frontend validates again before rendering.

ALTER TABLE messages ADD COLUMN view_json TEXT;
