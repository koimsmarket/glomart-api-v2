BEGIN;
SET LOCAL lock_timeout='3s';
SELECT pg_advisory_xact_lock(169,169);
ALTER TABLE gm_order_shop_attribution ADD COLUMN IF NOT EXISTS split_dispatch boolean;
ALTER TABLE gm_order_shop_attribution ALTER COLUMN split_dispatch SET DEFAULT true;
DO $$ BEGIN
 IF NOT EXISTS(SELECT FROM pg_constraint WHERE conrelid='gm_shop_commission_line'::regclass AND conname='gm_shop_fee_kinds_169') THEN
  ALTER TABLE gm_shop_commission_line DROP CONSTRAINT gm_shop_commission_line_kind_check,
    ADD CONSTRAINT gm_shop_fee_kinds_169 CHECK(kind IN ('margin','dispatch','smartfit','step1','step2','step3','step4','step5'));
 END IF;
END $$;
CREATE OR REPLACE VIEW gm_dispatch_fee_line AS
 SELECT j.order_no,i.original_line AS line_id,min(r.payer_shop) AS payer_shop,min(t.seller_id) AS payer_id
 FROM gm_dispatch_result r JOIN gm_dispatch_job j ON j.id=r.job_id
 JOIN gm_auto_order_work w ON w.work_id=j.work_id
 JOIN gm_auto_order_item i ON i.auto_order_no=w.auto_order_no AND i.order_no=j.order_no AND i.mall_code=j.mall
 JOIN LATERAL (
   SELECT seller_id,seller_kind FROM gm_shop_seller_terms s WHERE s.shop=r.payer_shop AND s.effective_at<=r.recorded_at
   ORDER BY effective_at DESC FETCH FIRST 1 ROW WITH TIES
 ) t ON true
 WHERE j.state='DONE' AND r.confirmed_at IS NOT NULL AND j.cost>0 AND j.vendor_no IS NOT NULL
 AND i.original_line IS NOT NULL AND i.ordered_quantity=i.quantity AND i.mall_order_no=j.vendor_no
 GROUP BY j.order_no,i.original_line HAVING count(*)=1 AND bool_and(t.seller_kind='business');
COMMIT;
