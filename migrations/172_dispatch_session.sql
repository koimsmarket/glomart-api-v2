BEGIN;
SET LOCAL lock_timeout='3s';
SELECT pg_advisory_xact_lock(172,172);
CREATE TABLE IF NOT EXISTS gm_dispatch_session(
 digest text PRIMARY KEY,
 browser_hash text NOT NULL UNIQUE,
 member_id text NOT NULL REFERENCES gm_dispatch_grant(member_id) ON DELETE CASCADE,
 grant_version timestamptz NOT NULL,
 login_at timestamptz NOT NULL DEFAULT now(),
 cookie_refreshed_at timestamptz NOT NULL DEFAULT now()
);
COMMIT;
