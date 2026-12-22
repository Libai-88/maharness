-- v27: user message image attachments (JSON array of base64 data URLs).
-- Validation happens in server/run/images.ts before storage; providers receive
-- them as LLMMessage.images for the creating run and recent vision turns.

ALTER TABLE messages ADD COLUMN images_json TEXT;
