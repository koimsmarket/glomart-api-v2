BEGIN;
SET LOCAL lock_timeout='4s';
SELECT pg_advisory_xact_lock(220,220);
CREATE TABLE IF NOT EXISTS gm_biz_account(
 member_id text PRIMARY KEY, master text, paused boolean NOT NULL DEFAULT false,
 rev bigint NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS gm_biz_device(
 id text PRIMARY KEY,member_id text NOT NULL REFERENCES gm_biz_account(member_id),browser_hash text NOT NULL,
 label text NOT NULL,blocked boolean NOT NULL DEFAULT false,seen timestamptz NOT NULL DEFAULT now(),
 translator text UNIQUE, digest text UNIQUE, credential text, UNIQUE(member_id,browser_hash)
);
CREATE TABLE IF NOT EXISTS gm_biz_shop(
 shop text PRIMARY KEY,owner_id text NOT NULL,paused boolean NOT NULL DEFAULT false,dispatch_paused boolean NOT NULL DEFAULT false
);
CREATE TABLE IF NOT EXISTS gm_biz_manager(
 shop text NOT NULL REFERENCES gm_biz_shop(shop),member_id text,
 owner_id text NOT NULL,permissions text[] NOT NULL, PRIMARY KEY(shop,member_id)
);
CREATE TABLE IF NOT EXISTS gm_biz_security_log(
 seq bigserial PRIMARY KEY,member_id text NOT NULL,device_id text NOT NULL,action text NOT NULL,
 target text NOT NULL,meta jsonb NOT NULL DEFAULT '{}',at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS gm_biz_log_member ON gm_biz_security_log(member_id,seq DESC);
INSERT INTO gm_biz_account(member_id) SELECT DISTINCT member_id FROM gm_dispatch_session JOIN gm_member USING(member_id) ON CONFLICT DO NOTHING;
INSERT INTO gm_biz_device(id,member_id,browser_hash,label,seen)
 SELECT md5(random()::text||s.browser_hash||clock_timestamp()::text),s.member_id,s.browser_hash,
 coalesce(p.pc,'기존 발주 기기'),s.login_at FROM gm_dispatch_session s JOIN gm_member m ON m.member_id=s.member_id
 LEFT JOIN gm_dispatch_profile p ON p.enabled AND p.member_id=s.member_id AND p.browser_hash=s.browser_hash
 ON CONFLICT DO NOTHING;
COMMIT;
