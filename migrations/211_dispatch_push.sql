BEGIN;
SET LOCAL lock_timeout='3s';
CREATE TABLE IF NOT EXISTS gm_dispatch_push(
 id bigserial PRIMARY KEY,order_no text NOT NULL,kind text NOT NULL,
 created_at timestamptz NOT NULL DEFAULT now(),due timestamptz DEFAULT now(),
 tries int NOT NULL DEFAULT 0,delivered text[] NOT NULL DEFAULT '{}',status text NOT NULL DEFAULT 'pending'
);
ALTER TABLE gm_dispatch_push ADD COLUMN IF NOT EXISTS auth_checkout text, ADD COLUMN IF NOT EXISTS auth_shop text, ADD COLUMN IF NOT EXISTS auth_work text;
CREATE UNIQUE INDEX IF NOT EXISTS gm_dispatch_auth_once ON gm_dispatch_push(auth_checkout) WHERE kind='auth';
CREATE INDEX IF NOT EXISTS gm_dispatch_push_due ON gm_dispatch_push(due) WHERE due IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS gm_dispatch_push_paid ON gm_dispatch_push(order_no) WHERE kind='paid';
CREATE OR REPLACE FUNCTION gm_capture_dispatch_push() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
 paid text[]:=ARRAY['PAID','PAYMENT_COMPLETE','PAYMENT_COMPLETED','COMPLETED','COMPLETE','DONE','SUCCESS','SETTLED'];
 requests text[]:=ARRAY['CANCEL_REQUESTED','CANCEL_PARTIAL_REQUESTED','CANCEL_PROCESSING','CANCEL_PARTIAL_PROCESSING'];
BEGIN
 IF upper(trim(NEW.customer_status))=ANY(requests) THEN
  IF TG_OP='INSERT' OR NOT (upper(trim(coalesce(OLD.customer_status,'')))=ANY(requests)) THEN
   INSERT INTO gm_dispatch_push(order_no,kind) VALUES(NEW.order_no,'cancel');
  END IF;
 ELSIF upper(trim(NEW.payment_status))=ANY(paid) AND
   (TG_OP='INSERT' OR NOT (upper(trim(coalesce(OLD.payment_status,'')))=ANY(paid))) THEN
  INSERT INTO gm_dispatch_push(order_no,kind) VALUES(NEW.order_no,'paid') ON CONFLICT DO NOTHING;
 END IF;
 RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS gm_dispatch_capture_push ON gm_order;
CREATE TRIGGER gm_dispatch_capture_push AFTER INSERT OR UPDATE OF payment_status,customer_status ON gm_order
 FOR EACH ROW EXECUTE FUNCTION gm_capture_dispatch_push();
COMMIT;
