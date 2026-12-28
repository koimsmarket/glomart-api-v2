BEGIN;
SET LOCAL lock_timeout='3s';
ALTER TABLE gm_member_device ADD COLUMN IF NOT EXISTS gm_lang text;
ALTER TABLE gm_member_device ADD COLUMN IF NOT EXISTS push_install_hash text;
CREATE TABLE IF NOT EXISTS gm_push_locale(
 install_hash text PRIMARY KEY, member_id text NOT NULL, gm_lang text NOT NULL,
 updated_at timestamptz NOT NULL DEFAULT now()
);
COMMIT;
