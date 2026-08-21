ALTER TABLE users
  ADD COLUMN locale TEXT NOT NULL DEFAULT 'en'
    CHECK (locale IN ('en', 'zh-CN', 'ja', 'ru'));

ALTER TABLE products
  ADD COLUMN upstream_provider TEXT NOT NULL DEFAULT '',
  ADD COLUMN category TEXT NOT NULL DEFAULT 'general',
  ADD COLUMN modality TEXT NOT NULL DEFAULT 'text'
    CHECK (modality IN ('text', 'image', 'video', 'audio', 'multimodal')),
  ADD COLUMN input_modalities JSONB NOT NULL DEFAULT '["text"]'::JSONB
    CHECK (jsonb_typeof(input_modalities) = 'array'),
  ADD COLUMN output_modalities JSONB NOT NULL DEFAULT '["text"]'::JSONB
    CHECK (jsonb_typeof(output_modalities) = 'array'),
  ADD COLUMN supported_parameters JSONB NOT NULL DEFAULT '[]'::JSONB
    CHECK (jsonb_typeof(supported_parameters) = 'array'),
  ADD COLUMN api_only BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN featured BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN catalog_source TEXT NOT NULL DEFAULT 'builtin',
  ADD COLUMN upstream_pricing JSONB NOT NULL DEFAULT '{}'::JSONB
    CHECK (jsonb_typeof(upstream_pricing) = 'object'),
  ADD COLUMN input_schema JSONB NOT NULL DEFAULT '{}'::JSONB
    CHECK (jsonb_typeof(input_schema) = 'object'),
  ADD COLUMN context_length BIGINT
    CHECK (context_length IS NULL OR context_length >= 0),
  ADD COLUMN catalog_updated_at TIMESTAMPTZ;

UPDATE products
SET upstream_provider = provider,
    featured = TRUE,
    catalog_source = 'builtin'
WHERE upstream_provider = '';

CREATE INDEX products_catalog_idx
  ON products(catalog_source, enabled, api_only, sort_order, id);
CREATE INDEX products_modality_idx
  ON products(modality, enabled, sort_order, id);

CREATE TABLE video_jobs (
  id UUID PRIMARY KEY,
  user_id BIGINT NOT NULL REFERENCES users(telegram_id) ON DELETE RESTRICT,
  api_key_id UUID NOT NULL REFERENCES api_keys(id) ON DELETE RESTRICT,
  client_request_id TEXT,
  upstream_id TEXT UNIQUE,
  provider TEXT NOT NULL DEFAULT 'ofox',
  product_id TEXT REFERENCES products(id) ON DELETE RESTRICT,
  model TEXT NOT NULL,
  prompt TEXT NOT NULL DEFAULT '',
  request_snapshot JSONB NOT NULL DEFAULT '{}'::JSONB
    CHECK (jsonb_typeof(request_snapshot) = 'object'),
  response_snapshot JSONB NOT NULL DEFAULT '{}'::JSONB
    CHECK (jsonb_typeof(response_snapshot) = 'object'),
  status TEXT NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'processing', 'completed', 'failed', 'cancelled', 'expired')),
  reserved_micros BIGINT NOT NULL DEFAULT 0 CHECK (reserved_micros >= 0),
  actual_cost_micros BIGINT NOT NULL DEFAULT 0 CHECK (actual_cost_micros >= 0),
  progress NUMERIC(5, 2) NOT NULL DEFAULT 0 CHECK (progress BETWEEN 0 AND 100),
  requested_duration_seconds NUMERIC(12, 3)
    CHECK (requested_duration_seconds IS NULL OR requested_duration_seconds >= 0),
  video_seconds NUMERIC(12, 3) CHECK (video_seconds IS NULL OR video_seconds >= 0),
  result_urls JSONB NOT NULL DEFAULT '[]'::JSONB
    CHECK (jsonb_typeof(result_urls) IN ('array', 'object')),
  error_message TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  processing_at TIMESTAMPTZ,
  completed_at TIMESTAMPTZ,
  expires_at TIMESTAMPTZ,
  settled_at TIMESTAMPTZ,
  CHECK (client_request_id IS NULL OR length(client_request_id) BETWEEN 1 AND 200),
  CHECK (upstream_id IS NULL OR length(upstream_id) > 0)
);

CREATE UNIQUE INDEX video_jobs_api_key_request_uidx
  ON video_jobs(api_key_id, client_request_id)
  WHERE client_request_id IS NOT NULL;
CREATE INDEX video_jobs_user_created_idx ON video_jobs(user_id, created_at DESC);
CREATE INDEX video_jobs_status_updated_idx ON video_jobs(status, updated_at);

ALTER TABLE balance_ledger
  ADD COLUMN video_job_id UUID REFERENCES video_jobs(id) ON DELETE RESTRICT;

CREATE UNIQUE INDEX ledger_video_job_type_uidx
  ON balance_ledger(video_job_id, type)
  WHERE video_job_id IS NOT NULL;

INSERT INTO schema_migrations(version, name)
VALUES (3, 'ofox_multimodel')
ON CONFLICT (version) DO NOTHING;
