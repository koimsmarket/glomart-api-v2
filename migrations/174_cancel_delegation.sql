BEGIN;
SET LOCAL lock_timeout='3s';
SELECT pg_advisory_xact_lock(174,174);
CREATE TABLE IF NOT EXISTS gm_cancel_delegation(
 profile_id bigint PRIMARY KEY REFERENCES gm_dispatch_profile,
 shop text NOT NULL, owner_id text NOT NULL, grant_version timestamptz NOT NULL,
 revision uuid UNIQUE NOT NULL, state text NOT NULL CHECK(state IN ('PENDING','ACTIVE','STOPPED')),
 envelope jsonb, CHECK((state='STOPPED')=(envelope IS NULL))
);
CREATE TABLE IF NOT EXISTS gm_cancel_incident(
 id bigserial PRIMARY KEY, owner_id text NOT NULL, revision uuid UNIQUE NOT NULL,
 tries int NOT NULL DEFAULT 0, due timestamptz DEFAULT now(), sent_at timestamptz
);
CREATE TABLE IF NOT EXISTS gm_cancel_attempt(
 job_id bigint PRIMARY KEY REFERENCES gm_dispatch_job, revision uuid NOT NULL,
 started_at timestamptz DEFAULT now(), state text NOT NULL CHECK(state IN ('VERIFY','SUBMITTED'))
);
CREATE OR REPLACE FUNCTION gm_drop_delegation() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF TG_TABLE_NAME='gm_dispatch_profile' THEN
 DELETE FROM gm_cancel_delegation WHERE profile_id=OLD.id;
 ELSE
 DELETE FROM gm_cancel_delegation WHERE owner_id=OLD.member_id;
 END IF;
 RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS gm_delegate_profile_change ON gm_dispatch_profile;
CREATE TRIGGER gm_delegate_profile_change AFTER UPDATE OF enabled,login,browser_hash,member_id,shop,mall ON gm_dispatch_profile
 FOR EACH ROW EXECUTE FUNCTION gm_drop_delegation();
DROP TRIGGER IF EXISTS gm_delegate_grant_change ON gm_dispatch_grant;
CREATE TRIGGER gm_delegate_grant_change AFTER UPDATE ON gm_dispatch_grant
 FOR EACH ROW EXECUTE FUNCTION gm_drop_delegation();
COMMIT;
