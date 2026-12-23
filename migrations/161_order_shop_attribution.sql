-- New orders only. Attribution is separate from payment and is not a payout.
BEGIN;
CREATE TABLE IF NOT EXISTS gm_order_shop_attribution (
 order_no text PRIMARY KEY REFERENCES gm_order(order_no) ON DELETE CASCADE,
 buyer text NOT NULL,
 captured_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 state text NOT NULL DEFAULT 'pending' CHECK(state IN ('pending','assigned','unassigned')),
 shop text, seller_id text, purchase_id text,
 next_try timestamptz NOT NULL DEFAULT now(),
 CHECK ((state='assigned')=(shop IS NOT NULL AND seller_id IS NOT NULL AND purchase_id IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS gm_order_shop_wait ON gm_order_shop_attribution(next_try) WHERE state='pending';
CREATE INDEX IF NOT EXISTS gm_order_shop_daily ON gm_order_shop_attribution(seller_id,captured_at) WHERE state='assigned';
CREATE OR REPLACE FUNCTION gm_capture_order_shop() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF TG_OP='UPDATE' AND upper(coalesce(OLD.order_status,'')) NOT IN ('PENDING_DETAIL','DRAFT','') THEN RETURN NEW; END IF;
 IF nullif(trim(NEW.member_id),'') IS NOT NULL AND upper(coalesce(NEW.order_status,'')) IN ('ORDERED','COMPLETED','PAID') THEN
  INSERT INTO gm_order_shop_attribution(order_no,buyer) VALUES(NEW.order_no,trim(NEW.member_id)) ON CONFLICT DO NOTHING;
 END IF;
 RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS gm_capture_order_shop_trg ON gm_order;
CREATE TRIGGER gm_capture_order_shop_trg AFTER INSERT OR UPDATE OF order_status ON gm_order
FOR EACH ROW EXECUTE FUNCTION gm_capture_order_shop();
COMMIT;
