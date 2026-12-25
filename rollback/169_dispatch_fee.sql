BEGIN;
-- Preserve fee evidence and closed settlements. Never roll back an allocated fee as a sale.
DO $$ BEGIN
 IF EXISTS(SELECT FROM gm_order_shop_attribution WHERE split_dispatch)
 OR EXISTS(SELECT FROM gm_shop_commission_line WHERE kind='dispatch') THEN
 RAISE EXCEPTION 'Review split orders before reverting policy'; END IF;
END $$;
ALTER TABLE gm_order_shop_attribution ALTER COLUMN split_dispatch DROP DEFAULT;
COMMIT;
