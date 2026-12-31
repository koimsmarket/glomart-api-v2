-- Only active basket options and completed after-sales actions need extra storage.
CREATE TABLE IF NOT EXISTS gm_shop_cart_month (
 shop text NOT NULL, seller_id text NOT NULL, month date NOT NULL,
 mall text NOT NULL, pi text NOT NULL, adds bigint NOT NULL,
 PRIMARY KEY(shop,seller_id,month,mall,pi)
);
CREATE TABLE IF NOT EXISTS gm_shop_cart_wait (
 id bigserial PRIMARY KEY, buyer text NOT NULL, captured_at timestamptz NOT NULL,
 options jsonb NOT NULL, retry_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS gm_shop_cart_due ON gm_shop_cart_wait(retry_at);
CREATE TABLE IF NOT EXISTS gm_shop_closed_claim (
 order_no text NOT NULL REFERENCES gm_order(order_no) ON DELETE CASCADE,
 kind text NOT NULL, request_key text NOT NULL, selection text,
 PRIMARY KEY(order_no,kind,request_key)
);
-- Order stores only the latest claim. Keep the selected lines, never the free-text reason.
CREATE OR REPLACE FUNCTION gm_shop_claim_snapshot() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE k text; s text;
BEGIN
 k:=upper(NEW.customer_status);
 IF upper(NEW.cs_status) IN ('RETURN_COMPLETED','EXCHANGE_COMPLETED','CANCEL_PARTIAL_COMPLETED','PARTIAL_CANCEL_COMPLETED') THEN k:=upper(NEW.cs_status); END IF;
 IF k IN ('RETURN_COMPLETED','EXCHANGE_COMPLETED','CANCEL_PARTIAL_COMPLETED','PARTIAL_CANCEL_COMPLETED') THEN
  s:=substring(NEW.cs_reason_text from '\[GM_CS_SELECTED_ITEMS_V001\] (\["[a-zA-Z0-9_:-]+"(,"[a-zA-Z0-9_:-]+")*\])$');
  IF s IS NOT NULL OR position('[GM_CS_SELECTED_ITEMS_V001]' in coalesce(NEW.cs_reason_text,''))=0 THEN
   INSERT INTO gm_shop_closed_claim VALUES(NEW.order_no,k,coalesce(NEW.cs_requested_at::text,'legacy'),s)
   ON CONFLICT(order_no,kind,request_key) DO UPDATE SET selection=excluded.selection;
  END IF;
 END IF;
 RETURN NEW;
END $$;
CREATE OR REPLACE TRIGGER gm_shop_claim_closed AFTER INSERT OR UPDATE OF customer_status,cs_status ON gm_order
 FOR EACH ROW EXECUTE FUNCTION gm_shop_claim_snapshot();
