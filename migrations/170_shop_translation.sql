CREATE TABLE IF NOT EXISTS gm_shop_translation (
 shop text PRIMARY KEY, member_id text NOT NULL,
 devices text[] NOT NULL, roles text[] NOT NULL, changed_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS gm_shop_translator (
 shop text REFERENCES gm_shop_translation ON DELETE CASCADE, device text NOT NULL,
 worker uuid UNIQUE NOT NULL, digest text UNIQUE NOT NULL, expires timestamptz NOT NULL,
 state text NOT NULL DEFAULT 'ready', seen timestamptz NOT NULL DEFAULT now(),
 saved bigint NOT NULL DEFAULT 0, last_save timestamptz, next_poll timestamptz,
 PRIMARY KEY(shop,device)
);
CREATE TABLE IF NOT EXISTS gm_shop_translation_scan (
 lang text PRIMARY KEY, cursor_data jsonb, pending jsonb NOT NULL DEFAULT '[]',
 owner_id uuid, ticket uuid, due timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE gm_shop_translator
 ADD COLUMN IF NOT EXISTS fill_saved bigint NOT NULL DEFAULT 0,
 ADD COLUMN IF NOT EXISTS dynamic_saved bigint NOT NULL DEFAULT 0,
 ADD COLUMN IF NOT EXISTS last_dynamic_poll timestamptz,
 ADD COLUMN IF NOT EXISTS last_fill_poll timestamptz;
ALTER TABLE gm_shop_translator ADD COLUMN IF NOT EXISTS cookie_refreshed_at timestamptz DEFAULT now();
-- Preserve revocation and never restore an expired credential.
UPDATE gm_shop_translator SET expires='infinity',cookie_refreshed_at=NULL
 WHERE isfinite(expires) AND expires>now();
