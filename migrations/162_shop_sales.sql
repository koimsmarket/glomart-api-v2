-- Requires 112 and 161. Never rewrite old rates or infer registration from a shop name.
BEGIN;
CREATE TABLE IF NOT EXISTS gm_shop_seller_terms (
 shop text NOT NULL CHECK(shop ~ '^AG[0-9]{6,16}$'),
 seller_id text NOT NULL,
 seller_kind text NOT NULL CHECK(seller_kind IN ('business','individual')),
 effective_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 PRIMARY KEY(shop,seller_id,effective_at)
);
ALTER TABLE gm_order_shop_attribution ADD COLUMN IF NOT EXISTS rates text;
ALTER TABLE gm_order_shop_attribution ADD COLUMN IF NOT EXISTS referrers text[];
CREATE OR REPLACE FUNCTION gm_lock_shop_terms() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 WITH RECURSIVE chain(id,depth,path) AS (
  SELECT NEW.buyer,0,ARRAY[NEW.buyer]
  UNION ALL
  SELECT p.member_id::text,c.depth+1,array_append(c.path,p.member_id::text)
  FROM chain c JOIN gm_member m ON m.member_id=c.id JOIN gm_member p ON p.member_id=m.recommender_id
  WHERE c.depth<5 AND NOT p.member_id=ANY(c.path)
 )
 SELECT coalesce(array_agg(id ORDER BY depth) FILTER(WHERE depth>0),ARRAY[]::text[]) INTO NEW.referrers FROM chain;
 NEW.rates:=COALESCE((SELECT config_value FROM gm_runtime_config WHERE config_key='shop_commission_draft' AND enabled),
 '{"step1":"1.20","step2":"0.60","step3":"0.30","step4":"0.20","step5":"0.10","smartfit":"1.00","business":"3.30","individual":"1.70"}');
 RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS gm_lock_shop_terms_trg ON gm_order_shop_attribution;
CREATE TRIGGER gm_lock_shop_terms_trg BEFORE INSERT ON gm_order_shop_attribution
FOR EACH ROW EXECUTE FUNCTION gm_lock_shop_terms();
CREATE INDEX IF NOT EXISTS gm_shop_buyer_orders ON gm_order_shop_attribution(buyer,captured_at DESC) WHERE state='assigned';
COMMIT;
