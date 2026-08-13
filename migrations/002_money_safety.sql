ALTER TABLE users
  DROP CONSTRAINT IF EXISTS users_balance_micros_check;

ALTER TABLE payments
  ADD COLUMN status TEXT NOT NULL DEFAULT 'paid'
    CHECK (status IN ('paid', 'refund_pending', 'refund_failed', 'refunded')),
  ADD COLUMN invoice_payload TEXT NOT NULL DEFAULT '',
  ADD COLUMN refunded_at TIMESTAMPTZ;

ALTER TABLE usage_records
  ADD COLUMN billing_status TEXT NOT NULL DEFAULT 'succeeded'
    CHECK (billing_status IN ('reserved', 'succeeded', 'failed')),
  ADD COLUMN reserved_micros BIGINT NOT NULL DEFAULT 0
    CHECK (reserved_micros >= 0);

UPDATE usage_records
SET billing_status = CASE WHEN success THEN 'succeeded' ELSE 'failed' END;

ALTER TABLE balance_ledger
  DROP CONSTRAINT IF EXISTS balance_ledger_usage_id_key,
  DROP CONSTRAINT IF EXISTS balance_ledger_payment_id_key;

CREATE INDEX IF NOT EXISTS ledger_usage_idx ON balance_ledger(usage_id);
CREATE INDEX IF NOT EXISTS ledger_payment_idx ON balance_ledger(payment_id);

CREATE TABLE payment_refunds (
  id UUID PRIMARY KEY,
  payment_id UUID NOT NULL UNIQUE REFERENCES payments(id) ON DELETE RESTRICT,
  user_id BIGINT NOT NULL REFERENCES users(telegram_id) ON DELETE RESTRICT,
  telegram_charge_id TEXT NOT NULL UNIQUE,
  credits_micros BIGINT NOT NULL CHECK (credits_micros > 0),
  status TEXT NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'failed', 'completed')),
  failure_message TEXT NOT NULL DEFAULT '',
  requested_by BIGINT REFERENCES users(telegram_id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  completed_at TIMESTAMPTZ
);
CREATE INDEX payment_refunds_user_created_idx
  ON payment_refunds(user_id, created_at DESC);

ALTER TABLE balance_ledger
  ADD COLUMN refund_id UUID UNIQUE REFERENCES payment_refunds(id) ON DELETE RESTRICT;

INSERT INTO schema_migrations(version, name)
VALUES (2, 'money_safety')
ON CONFLICT (version) DO NOTHING;
