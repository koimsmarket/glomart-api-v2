BEGIN;
SET LOCAL lock_timeout='3s';
ALTER TABLE gm_auto_order_item ADD COLUMN IF NOT EXISTS original_line text;
CREATE TABLE IF NOT EXISTS gm_dispatch_policy(
 singleton boolean PRIMARY KEY DEFAULT true CHECK(singleton),
 enabled boolean NOT NULL DEFAULT false, minutes int NOT NULL DEFAULT 15 CHECK(minutes BETWEEN 1 AND 1440),
 margin_bp int NOT NULL DEFAULT 0 CHECK(margin_bp BETWEEN 0 AND 9999),
 parents jsonb NOT NULL DEFAULT '{}', revision int NOT NULL DEFAULT 1
);
INSERT INTO gm_dispatch_policy DEFAULT VALUES ON CONFLICT DO NOTHING;
CREATE TABLE IF NOT EXISTS gm_dispatch_inbox(
 order_no text PRIMARY KEY, arrived timestamptz DEFAULT now(), retry_at timestamptz DEFAULT now(),
 attempts int DEFAULT 0, synced boolean DEFAULT false
);
CREATE INDEX IF NOT EXISTS gm_dispatch_inbox_due ON gm_dispatch_inbox(retry_at) WHERE NOT synced;
CREATE TABLE IF NOT EXISTS gm_dispatch_auto(
 work_id bigint PRIMARY KEY REFERENCES gm_auto_order_work ON DELETE CASCADE,
 owner_id text, held boolean NOT NULL DEFAULT false, offline_since timestamptz,
 job_id bigint UNIQUE REFERENCES gm_dispatch_job, quote bigint, note text
);
CREATE TABLE IF NOT EXISTS gm_dispatch_result(
 job_id bigint PRIMARY KEY REFERENCES gm_dispatch_job, sales_shop text, assigned_shop text NOT NULL,
 operator_id text NOT NULL, operator_kind text NOT NULL, payer_shop text NOT NULL,
 recorded_by text NOT NULL, recorded_at timestamptz NOT NULL DEFAULT now(),
 confirmed_by text, confirmed_at timestamptz, evidence text
);
CREATE INDEX IF NOT EXISTS gm_dispatch_performance ON gm_dispatch_result(operator_id,confirmed_at);
CREATE TABLE IF NOT EXISTS gm_dispatch_presence(
 profile_id bigint PRIMARY KEY REFERENCES gm_dispatch_profile, seen timestamptz NOT NULL,
 grant_version timestamptz NOT NULL
);
CREATE OR REPLACE FUNCTION gm_dispatch_capture() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF TG_OP='UPDATE' AND upper(trim(OLD.payment_status)) IN ('PAID','PAYMENT_COMPLETE','PAYMENT_COMPLETED','COMPLETED','COMPLETE','DONE','SUCCESS','SETTLED') THEN RETURN NEW; END IF;
 IF EXISTS(SELECT FROM gm_dispatch_policy WHERE enabled) THEN
  INSERT INTO gm_dispatch_inbox(order_no) VALUES(NEW.order_no) ON CONFLICT DO NOTHING;
 END IF;
 RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS gm_dispatch_paid ON gm_order;
CREATE TRIGGER gm_dispatch_paid AFTER INSERT OR UPDATE OF payment_status ON gm_order
 FOR EACH ROW WHEN (upper(trim(NEW.payment_status)) IN ('PAID','PAYMENT_COMPLETE','PAYMENT_COMPLETED','COMPLETED','COMPLETE','DONE','SUCCESS','SETTLED'))
 EXECUTE FUNCTION gm_dispatch_capture();
COMMIT;
