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

COMMIT;
