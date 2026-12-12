CREATE TABLE IF NOT EXISTS gm_dynamic_search_source (
  search_id text NOT NULL,
  type text NOT NULL CHECK (type IN ('PRODUCT','OPTION')),
  mall_code text NOT NULL CHECK (mall_code = 'CPKR'),
  code text NOT NULL,
  source_text text NOT NULL,
  parent_code text,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (search_id, type, mall_code, code)
);

CREATE TABLE IF NOT EXISTS gm_dynamic_translation_job (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  type text NOT NULL,
  mall_code text NOT NULL,
  code text NOT NULL,
  source_text text NOT NULL,
  lang text NOT NULL,
  priority smallint NOT NULL,
  pivot boolean NOT NULL DEFAULT false,
  state text NOT NULL DEFAULT 'waiting' CHECK (state IN ('waiting','leased','done','failed')),
  available_at timestamptz NOT NULL DEFAULT now(),
  lease_until timestamptz,
  worker_id uuid,
  lease_token uuid,
  result text,
  last_error text,
  error_count integer NOT NULL DEFAULT 0,
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS gm_dynamic_translation_identity_idx
  ON gm_dynamic_translation_job (type, mall_code, code, md5(source_text), lang);
CREATE INDEX IF NOT EXISTS gm_dynamic_translation_ready_idx
  ON gm_dynamic_translation_job (priority, available_at, id) WHERE state IN ('waiting','leased');
CREATE INDEX IF NOT EXISTS gm_dynamic_search_parent_idx ON gm_dynamic_search_source (search_id, parent_code);
CREATE INDEX IF NOT EXISTS gm_dynamic_search_source_expiry_idx ON gm_dynamic_search_source (created_at);
