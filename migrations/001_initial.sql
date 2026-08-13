CREATE TABLE IF NOT EXISTS schema_migrations (
  version INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS users (
  telegram_id BIGINT PRIMARY KEY,
  username TEXT NOT NULL DEFAULT '',
  first_name TEXT NOT NULL DEFAULT '用户',
  last_name TEXT NOT NULL DEFAULT '',
  role TEXT NOT NULL DEFAULT 'user' CHECK (role IN ('user', 'admin')),
  balance_micros BIGINT NOT NULL DEFAULT 0 CHECK (balance_micros >= 0),
  selected_product_id TEXT NOT NULL DEFAULT 'deepseek-v4-flash',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  last_seen_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS products (
  id TEXT PRIMARY KEY,
  provider TEXT NOT NULL,
  name TEXT NOT NULL,
  short_name TEXT NOT NULL,
  model TEXT NOT NULL,
  icon TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  enabled BOOLEAN NOT NULL DEFAULT TRUE,
  input_cny_per_million NUMERIC(18, 6) NOT NULL DEFAULT 0 CHECK (input_cny_per_million >= 0),
  output_cny_per_million NUMERIC(18, 6) NOT NULL DEFAULT 0 CHECK (output_cny_per_million >= 0),
  minimum_charge_micros BIGINT NOT NULL DEFAULT 0 CHECK (minimum_charge_micros >= 0),
  sort_order INTEGER NOT NULL DEFAULT 0,
  admin_updated BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ
);

ALTER TABLE users
  ADD CONSTRAINT users_selected_product_fk
  FOREIGN KEY (selected_product_id) REFERENCES products(id)
  DEFERRABLE INITIALLY DEFERRED;

CREATE TABLE IF NOT EXISTS api_keys (
  id UUID PRIMARY KEY,
  user_id BIGINT NOT NULL REFERENCES users(telegram_id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  prefix TEXT NOT NULL,
  last4 TEXT NOT NULL,
  key_hash CHAR(64) NOT NULL UNIQUE,
  active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  last_used_at TIMESTAMPTZ,
  revoked_at TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS api_keys_user_active_idx ON api_keys(user_id, active);

CREATE TABLE IF NOT EXISTS usage_records (
  id UUID PRIMARY KEY,
  user_id BIGINT NOT NULL REFERENCES users(telegram_id) ON DELETE RESTRICT,
  product_id TEXT NOT NULL REFERENCES products(id) ON DELETE RESTRICT,
  provider TEXT NOT NULL,
  model TEXT NOT NULL,
  input_tokens BIGINT NOT NULL DEFAULT 0 CHECK (input_tokens >= 0),
  output_tokens BIGINT NOT NULL DEFAULT 0 CHECK (output_tokens >= 0),
  cost_micros BIGINT NOT NULL DEFAULT 0 CHECK (cost_micros >= 0),
  source TEXT NOT NULL DEFAULT 'bot',
  success BOOLEAN NOT NULL DEFAULT TRUE,
  latency_ms INTEGER NOT NULL DEFAULT 0 CHECK (latency_ms >= 0),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS usage_user_created_idx ON usage_records(user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS usage_created_idx ON usage_records(created_at DESC);

CREATE TABLE IF NOT EXISTS payments (
  id UUID PRIMARY KEY,
  user_id BIGINT NOT NULL REFERENCES users(telegram_id) ON DELETE RESTRICT,
  pack_id TEXT NOT NULL,
  stars INTEGER NOT NULL CHECK (stars > 0),
  credits_micros BIGINT NOT NULL CHECK (credits_micros > 0),
  telegram_charge_id TEXT NOT NULL UNIQUE,
  provider_charge_id TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS payments_user_created_idx ON payments(user_id, created_at DESC);

CREATE TABLE IF NOT EXISTS balance_ledger (
  id UUID PRIMARY KEY,
  user_id BIGINT NOT NULL REFERENCES users(telegram_id) ON DELETE RESTRICT,
  type TEXT NOT NULL,
  amount_micros BIGINT NOT NULL,
  note TEXT NOT NULL DEFAULT '',
  usage_id UUID UNIQUE REFERENCES usage_records(id) ON DELETE RESTRICT,
  payment_id UUID UNIQUE REFERENCES payments(id) ON DELETE RESTRICT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS ledger_user_created_idx ON balance_ledger(user_id, created_at DESC);

CREATE TABLE IF NOT EXISTS provider_checks (
  provider TEXT PRIMARY KEY,
  success BOOLEAN NOT NULL,
  model TEXT NOT NULL DEFAULT '',
  message TEXT NOT NULL DEFAULT '',
  target TEXT NOT NULL DEFAULT '',
  latency_ms INTEGER NOT NULL DEFAULT 0 CHECK (latency_ms >= 0),
  checked_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS processed_updates (
  update_id BIGINT PRIMARY KEY,
  received_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS processed_updates_received_idx ON processed_updates(received_at);

CREATE TABLE IF NOT EXISTS admin_audit_logs (
  id UUID PRIMARY KEY,
  actor_user_id BIGINT REFERENCES users(telegram_id) ON DELETE SET NULL,
  action TEXT NOT NULL,
  target_type TEXT NOT NULL,
  target_id TEXT NOT NULL DEFAULT '',
  details JSONB NOT NULL DEFAULT '{}'::JSONB,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS audit_created_idx ON admin_audit_logs(created_at DESC);

CREATE TABLE IF NOT EXISTS product_price_versions (
  id BIGSERIAL PRIMARY KEY,
  product_id TEXT NOT NULL REFERENCES products(id) ON DELETE RESTRICT,
  model TEXT NOT NULL,
  input_cny_per_million NUMERIC(18, 6) NOT NULL,
  output_cny_per_million NUMERIC(18, 6) NOT NULL,
  minimum_charge_micros BIGINT NOT NULL,
  changed_by BIGINT REFERENCES users(telegram_id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS price_versions_product_idx ON product_price_versions(product_id, created_at DESC);

CREATE TABLE IF NOT EXISTS conversation_sessions (
  id UUID PRIMARY KEY,
  user_id BIGINT NOT NULL REFERENCES users(telegram_id) ON DELETE CASCADE,
  product_id TEXT NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (user_id, product_id)
);

CREATE TABLE IF NOT EXISTS conversation_messages (
  id BIGSERIAL PRIMARY KEY,
  session_id UUID NOT NULL REFERENCES conversation_sessions(id) ON DELETE CASCADE,
  role TEXT NOT NULL CHECK (role IN ('user', 'assistant', 'system')),
  content TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS conversation_messages_session_idx
  ON conversation_messages(session_id, id DESC);

INSERT INTO schema_migrations(version, name)
VALUES (1, 'initial')
ON CONFLICT (version) DO NOTHING;
