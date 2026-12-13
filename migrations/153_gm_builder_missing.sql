BEGIN;

CREATE TABLE IF NOT EXISTS public.gm_builder_missing_scan (
  kind text NOT NULL,
  mall_code text NOT NULL,
  last_created timestamp NOT NULL DEFAULT '-infinity',
  last_id text NOT NULL DEFAULT '',
  covered_until timestamp NOT NULL DEFAULT '-infinity',
  scanned bigint NOT NULL DEFAULT 0,
  total bigint,
  total_at timestamptz,
  PRIMARY KEY (kind, mall_code)
);

CREATE TABLE IF NOT EXISTS public.gm_builder_missing (
  kind text NOT NULL,
  mall_code text NOT NULL,
  source_id text NOT NULL,
  code text NOT NULL,
  translation_code text NOT NULL,
  registered_at timestamp NOT NULL,
  original text NOT NULL,
  langs text[] NOT NULL CHECK (cardinality(langs) > 0),
  PRIMARY KEY (kind, mall_code, source_id)
);
CREATE INDEX IF NOT EXISTS gm_builder_missing_langs_idx ON public.gm_builder_missing USING gin(langs);
CREATE INDEX IF NOT EXISTS gm_builder_missing_order_idx
  ON public.gm_builder_missing (registered_at,kind,mall_code,source_id);
CREATE INDEX IF NOT EXISTS gm_builder_missing_translation_idx
  ON public.gm_builder_missing (kind,mall_code,translation_code);

CREATE TABLE IF NOT EXISTS public.gm_builder_missing_counts (
  lang text PRIMARY KEY,
  found bigint NOT NULL DEFAULT 0,
  pending bigint NOT NULL DEFAULT 0,
  product_translated bigint,
  product_missing bigint,
  option_translated bigint,
  option_missing bigint
);

CREATE OR REPLACE FUNCTION public.gm_builder_missing_complete() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE task record;
        translated jsonb := to_jsonb(NEW);
        remaining text[];
        finished text;
BEGIN
  FOR task IN
    SELECT * FROM public.gm_builder_missing
    WHERE kind=TG_ARGV[0] AND mall_code=NEW.mall_code
      AND translation_code=translated->>TG_ARGV[1]
      AND original IN (translated->>'ko',translated->>'en')
    ORDER BY source_id FOR UPDATE
  LOOP
    remaining := ARRAY(SELECT l FROM unnest(task.langs) l WHERE btrim(coalesce(translated->>l,''))='');
    IF remaining = task.langs THEN CONTINUE; END IF;
    IF cardinality(remaining)=0 THEN
      DELETE FROM public.gm_builder_missing WHERE (kind,mall_code,source_id)=(task.kind,task.mall_code,task.source_id);
    ELSE
      UPDATE public.gm_builder_missing SET langs=remaining WHERE (kind,mall_code,source_id)=(task.kind,task.mall_code,task.source_id);
    END IF;
    FOR finished IN SELECT l FROM unnest(task.langs) l WHERE NOT l=ANY(remaining) ORDER BY l LOOP
      UPDATE public.gm_builder_missing_counts SET pending=pending-1 WHERE lang=finished;
    END LOOP;
  END LOOP;
  RETURN NEW;
END; $$;

DROP TRIGGER IF EXISTS gm_builder_missing_complete ON public.gm_product_translation;
CREATE TRIGGER gm_builder_missing_complete AFTER INSERT OR UPDATE ON public.gm_product_translation
FOR EACH ROW EXECUTE FUNCTION public.gm_builder_missing_complete('PRODUCT','product_id');
DROP TRIGGER IF EXISTS gm_builder_missing_complete ON public.gm_option_translation;
CREATE TRIGGER gm_builder_missing_complete AFTER INSERT OR UPDATE ON public.gm_option_translation
FOR EACH ROW EXECUTE FUNCTION public.gm_builder_missing_complete('OPTION','pi_vi');

-- Persisted translated/missing counters: update on committed translation changes.
-- Uninitialized (NULL) columns are left untouched until the one-time bootstrap.
CREATE OR REPLACE FUNCTION public.gm_builder_translation_count_delta() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  lang text;
  old_text text;
  new_text text;
  delta bigint;
  matches bigint;
  translated_col text;
  missing_col text;
  old_json jsonb := CASE WHEN TG_OP='INSERT' THEN '{}'::jsonb ELSE to_jsonb(OLD) END;
  new_json jsonb := to_jsonb(NEW);
BEGIN
  IF TG_ARGV[0]='PRODUCT' THEN
    SELECT count(*) INTO matches FROM public.gm_product s
    WHERE s.mall_code=NEW.mall_code AND s.product_id=NEW.product_id;
    translated_col := 'product_translated'; missing_col := 'product_missing';
  ELSE
    SELECT count(*) INTO matches FROM public.gm_product_option s
    WHERE s.mall_code=NEW.mall_code AND (s.product_id||'_'||s.vendor_item_id)=NEW.pi_vi
      AND coalesce(s.active_yn,'Y')='Y' AND s.vendor_item_id<>'';
    translated_col := 'option_translated'; missing_col := 'option_missing';
  END IF;
  IF matches=0 THEN RETURN NEW; END IF;
  FOR lang IN SELECT c.lang FROM public.gm_builder_missing_counts c LOOP
    old_text := btrim(coalesce(old_json->>lang,''));
    new_text := btrim(coalesce(new_json->>lang,''));
    IF (old_text<>'')=(new_text<>'') THEN CONTINUE; END IF;
    delta := CASE WHEN new_text<>'' THEN matches ELSE -matches END;
    EXECUTE format('UPDATE public.gm_builder_missing_counts SET %I=%I+$1, %I=%I-$1 WHERE lang=$2 AND %I IS NOT NULL AND %I IS NOT NULL',
      translated_col,translated_col,missing_col,missing_col,translated_col,missing_col)
    USING delta,lang;
  END LOOP;
  RETURN NEW;
END; $$;

DROP TRIGGER IF EXISTS gm_builder_translation_count_delta ON public.gm_product_translation;
CREATE TRIGGER gm_builder_translation_count_delta AFTER INSERT OR UPDATE ON public.gm_product_translation
FOR EACH ROW EXECUTE FUNCTION public.gm_builder_translation_count_delta('PRODUCT');
DROP TRIGGER IF EXISTS gm_builder_translation_count_delta ON public.gm_option_translation;
CREATE TRIGGER gm_builder_translation_count_delta AFTER INSERT OR UPDATE ON public.gm_option_translation
FOR EACH ROW EXECUTE FUNCTION public.gm_builder_translation_count_delta('OPTION');

COMMIT;
