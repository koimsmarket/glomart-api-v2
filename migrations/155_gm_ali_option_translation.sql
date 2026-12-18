-- Apply once after API V087, using the existing 154 incremental scan.
DO $ali$
BEGIN
 SET LOCAL lock_timeout='2s';
 SET LOCAL search_path=pg_catalog,public;
 CREATE FUNCTION public.gm_ali_option_changed() RETURNS trigger LANGUAGE plpgsql AS $fn$
 BEGIN
   INSERT INTO public.gm_scan_changes(kind,mall,key,saved)
   VALUES ('OPTION','ALKR',NEW.product_id||'_'||coalesce(NEW.vendor_item_id,''),false);
   RETURN NULL;
 END
 $fn$;
 CREATE TRIGGER gm_ali_option_changed AFTER UPDATE OF option_name ON public.gm_product_option
 FOR EACH ROW WHEN (NEW.mall_code='ALKR' AND OLD.mall_code='ALKR'
 AND coalesce(NEW.option_display_name,'') !~ '[^[:space:]]'
 AND OLD.option_name IS DISTINCT FROM NEW.option_name
 AND OLD.option_display_name IS NOT DISTINCT FROM NEW.option_display_name
 AND OLD.product_id=NEW.product_id AND OLD.vendor_item_id=NEW.vendor_item_id)
 EXECUTE FUNCTION public.gm_ali_option_changed();
END
$ali$;
WITH added AS (
 INSERT INTO public.gm_scan_changes(kind,mall,key,saved)
 SELECT DISTINCT 'OPTION','ALKR',o.product_id||'_'||o.vendor_item_id,false
 FROM public.gm_product_option o JOIN public.gm_scan_inventory i
 ON i.kind='OPTION' AND i.mall='ALKR' AND i.source_id=o.pi_ii_vi AND i.origin IS NULL
 WHERE o.mall_code='ALKR' AND coalesce(o.active_yn,'Y')='Y'
 AND coalesce(o.option_display_name,'') !~ '[^[:space:]]' AND o.option_name ~ '[가-힣ㄱ-ㅎㅏ-ㅣ]'
 AND o.product_id<>'' AND o.vendor_item_id<>'' AND strpos(o.product_id,'_')=0 AND strpos(o.vendor_item_id,'_')=0
 RETURNING 1
) SELECT count(*) AS queued FROM added;
