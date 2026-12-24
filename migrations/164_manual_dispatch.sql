-- Apply after 101, 161, 162. No automatic migration of old account credentials.
BEGIN;
SET LOCAL lock_timeout='3s';
SELECT pg_advisory_xact_lock(164, 164);
CREATE TABLE IF NOT EXISTS gm_dispatch_grant(
 member_id text PRIMARY KEY, shop text NOT NULL CHECK(shop ~ '^AG[0-9]{6,16}$'),
 kind text NOT NULL CHECK(kind IN ('HQ','BUSINESS')), enabled boolean NOT NULL,
 approved_by text NOT NULL, changed_at timestamptz NOT NULL DEFAULT now()
);
INSERT INTO gm_dispatch_grant VALUES ('derzon','AG000001','HQ',true,'bootstrap',now())
 ON CONFLICT DO NOTHING;
CREATE TABLE IF NOT EXISTS gm_dispatch_profile(
 id bigserial PRIMARY KEY, shop text NOT NULL, member_id text NOT NULL REFERENCES gm_dispatch_grant,
 mall text NOT NULL CHECK(mall IN ('CPKR','ALKR')), login text NOT NULL,
 pc text NOT NULL, profile text NOT NULL, browser_hash text NOT NULL,
 enabled boolean NOT NULL DEFAULT true, created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS gm_dp_browser ON gm_dispatch_profile(browser_hash) WHERE enabled;
CREATE UNIQUE INDEX IF NOT EXISTS gm_dp_login ON gm_dispatch_profile(mall,lower(login)) WHERE enabled;
CREATE UNIQUE INDEX IF NOT EXISTS gm_dp_label ON gm_dispatch_profile(lower(pc),lower(profile)) WHERE enabled;
CREATE TABLE IF NOT EXISTS gm_dispatch_job(
 id bigserial PRIMARY KEY, work_id bigint NOT NULL REFERENCES gm_auto_order_work,
 profile_id bigint NOT NULL REFERENCES gm_dispatch_profile,
 order_no text NOT NULL, mall text NOT NULL, shop text NOT NULL, member_id text NOT NULL,
 state text NOT NULL CHECK(state IN ('CHECKING','VERIFY','DONE','RELEASED')),
 vendor_no text, cost bigint, created_at timestamptz DEFAULT now(), changed_at timestamptz DEFAULT now(),
 CHECK(state <> 'DONE' OR (vendor_no IS NOT NULL AND cost IS NOT NULL AND cost>0))
);
CREATE UNIQUE INDEX IF NOT EXISTS gm_dj_profile ON gm_dispatch_job(profile_id) WHERE state IN ('CHECKING','VERIFY');
CREATE UNIQUE INDEX IF NOT EXISTS gm_dj_order ON gm_dispatch_job(order_no,mall) WHERE state <> 'RELEASED';
CREATE UNIQUE INDEX IF NOT EXISTS gm_dj_vendor ON gm_dispatch_job(mall,lower(vendor_no)) WHERE vendor_no IS NOT NULL;
CREATE TABLE IF NOT EXISTS gm_dispatch_log(
 id bigserial PRIMARY KEY, actor text NOT NULL, action text NOT NULL, details jsonb NOT NULL,
 logged_at timestamptz NOT NULL DEFAULT now()
);
COMMIT;
