-- V085. Apply once after 153, before starting the V085 worker.
-- No application startup DDL. A manual baseline is required after upgrade.
BEGIN;
SET LOCAL lock_timeout='5s';
CREATE TABLE public.gm_scan_control (
  id boolean PRIMARY KEY DEFAULT true CHECK(id),
  enabled boolean NOT NULL DEFAULT true,
  seconds integer NOT NULL DEFAULT 60 CHECK(seconds IN (30,60,300,600)),
  requested boolean NOT NULL DEFAULT false,
  running text, started timestamptz, last_full timestamptz, last_auto timestamptz,
  finished timestamptz, error text, progress jsonb
);
INSERT INTO public.gm_scan_control DEFAULT VALUES;

-- Append-only events: a concurrent writer never overwrites an in-flight change.
CREATE TABLE public.gm_scan_changes (
  id bigserial PRIMARY KEY, kind text NOT NULL, mall text NOT NULL,
  key text NOT NULL, saved boolean NOT NULL
);
CREATE INDEX gm_scan_saved ON public.gm_scan_changes(id) WHERE saved;
CREATE TABLE public.gm_scan_inventory (
  kind text NOT NULL, mall text NOT NULL, key text NOT NULL,
  source_id text NOT NULL, origin text, missing text[] NOT NULL, refresh text[] NOT NULL,
  PRIMARY KEY(kind,mall,key,source_id)
);
CREATE INDEX gm_inventory_source ON public.gm_scan_inventory(kind,mall,source_id);
ALTER TABLE public.gm_builder_missing_counts
  ADD COLUMN product_refresh bigint, ADD COLUMN option_refresh bigint;
CREATE INDEX IF NOT EXISTS gm_scan_option_lookup ON public.gm_product_option
 (mall_code, (product_id || '_' || coalesce(vendor_item_id,'')));
CREATE INDEX IF NOT EXISTS gm_scan_product_lookup ON public.gm_product(mall_code,product_id);

CREATE FUNCTION public.gm_scan_changed() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  k text := TG_ARGV[0];
  saved_row boolean := TG_ARGV[1]='translation';
  old_key text;
  new_key text;
BEGIN
  IF TG_OP <> 'INSERT' THEN
    IF k='PRODUCT' THEN old_key:=OLD.product_id;
    ELSIF saved_row THEN old_key:=OLD.pi_vi;
    ELSE old_key:=OLD.product_id||'_'||coalesce(OLD.vendor_item_id,''); END IF;
  END IF;
  IF TG_OP <> 'DELETE' THEN
    IF k='PRODUCT' THEN new_key:=NEW.product_id;
    ELSIF saved_row THEN new_key:=NEW.pi_vi;
    ELSE new_key:=NEW.product_id||'_'||coalesce(NEW.vendor_item_id,''); END IF;
  END IF;
  IF TG_OP='UPDATE' AND NOT saved_row AND OLD.mall_code=NEW.mall_code AND old_key=new_key THEN
    IF k='PRODUCT' THEN
      IF (OLD.product_uid,OLD.product_name,OLD.created_at) IS NOT DISTINCT FROM
         (NEW.product_uid,NEW.product_name,NEW.created_at) THEN RETURN NULL; END IF;
    ELSE
      IF (OLD.pi_ii_vi,OLD.option_display_name,OLD.active_yn,OLD.created_at) IS NOT DISTINCT FROM
         (NEW.pi_ii_vi,NEW.option_display_name,NEW.active_yn,NEW.created_at) THEN RETURN NULL; END IF;
    END IF;
  END IF;
  IF TG_OP<>'DELETE' AND NEW.mall_code IN ('CPKR','ALKR') THEN
    INSERT INTO public.gm_scan_changes(kind,mall,key,saved) VALUES(k,NEW.mall_code,new_key,saved_row);
  END IF;
  IF TG_OP<>'INSERT' AND OLD.mall_code IN ('CPKR','ALKR')
     AND (TG_OP='DELETE' OR (OLD.mall_code,old_key) IS DISTINCT FROM (NEW.mall_code,new_key)) THEN
    INSERT INTO public.gm_scan_changes(kind,mall,key,saved) VALUES(k,OLD.mall_code,old_key,saved_row);
  END IF;
  RETURN NULL;
END $$;
-- A single owner now updates the queue AND counts. Never double-apply 153 deltas.
DROP TRIGGER gm_builder_missing_complete ON public.gm_product_translation;
DROP TRIGGER gm_builder_missing_complete ON public.gm_option_translation;
DROP TRIGGER gm_builder_translation_count_delta ON public.gm_product_translation;
DROP TRIGGER gm_builder_translation_count_delta ON public.gm_option_translation;
CREATE TRIGGER gm_scan_changed AFTER INSERT OR UPDATE OR DELETE ON public.gm_product
 FOR EACH ROW EXECUTE FUNCTION public.gm_scan_changed('PRODUCT','source');
CREATE TRIGGER gm_scan_changed AFTER INSERT OR UPDATE OR DELETE ON public.gm_product_option
 FOR EACH ROW EXECUTE FUNCTION public.gm_scan_changed('OPTION','source');
CREATE TRIGGER gm_scan_changed AFTER INSERT OR UPDATE OR DELETE ON public.gm_product_translation
 FOR EACH ROW EXECUTE FUNCTION public.gm_scan_changed('PRODUCT','translation');
CREATE TRIGGER gm_scan_changed AFTER INSERT OR UPDATE OR DELETE ON public.gm_option_translation
 FOR EACH ROW EXECUTE FUNCTION public.gm_scan_changed('OPTION','translation');
COMMIT;
