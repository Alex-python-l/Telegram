ALTER TABLE conversation_sessions
  ADD COLUMN message_thread_id BIGINT NOT NULL DEFAULT 0;

ALTER TABLE conversation_sessions
  ADD CONSTRAINT conversation_sessions_thread_id_nonnegative
  CHECK (message_thread_id >= 0);

ALTER TABLE conversation_sessions
  DROP CONSTRAINT IF EXISTS conversation_sessions_user_id_product_id_key;

ALTER TABLE conversation_sessions
  ADD CONSTRAINT conversation_sessions_user_product_thread_key
  UNIQUE (user_id, product_id, message_thread_id);

CREATE INDEX IF NOT EXISTS conversation_sessions_user_thread_idx
  ON conversation_sessions(user_id, message_thread_id, updated_at DESC);

INSERT INTO schema_migrations(version, name)
VALUES (4, 'private_chat_topics')
ON CONFLICT (version) DO NOTHING;
