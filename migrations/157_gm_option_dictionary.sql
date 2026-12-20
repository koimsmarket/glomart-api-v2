-- Apply once after 154/155 and the collector deployment. No write to translations.
BEGIN;
SET LOCAL lock_timeout='2s';
DO $$ BEGIN
 IF current_database()<>'postgres' OR to_regclass('public.gm_scan_changes') IS NULL
 OR to_regclass('public.gm_scan_option_lookup') IS NULL OR to_regclass('public.gm_option_translation') IS NULL
 THEN RAISE EXCEPTION 'Expected Glomart postgres with migration 154'; END IF;
END $$;
CREATE TABLE public.gm_option_phrase_control (
 singleton boolean PRIMARY KEY DEFAULT true CHECK(singleton),
 enabled boolean NOT NULL DEFAULT false,
 processed bigint NOT NULL DEFAULT 0, added bigint NOT NULL DEFAULT 0,
 last_batch timestamptz, last_error text
);
INSERT INTO public.gm_option_phrase_control DEFAULT VALUES;
CREATE TABLE public.gm_option_dictionary (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  phrase text NOT NULL CHECK (phrase <> ''),
  -- Long option fragments may exceed PostgreSQL's btree entry size.
  phrase_key bytea NOT NULL UNIQUE CHECK (phrase_key=sha256(convert_to(phrase,'UTF8'))),
  first_seen timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE public.gm_option_phrase_use (
  mall text NOT NULL, option_key text NOT NULL,
  phrase_id bigint NOT NULL REFERENCES public.gm_option_dictionary(id),
  translations jsonb NOT NULL,
  PRIMARY KEY(mall,option_key,phrase_id)
);
CREATE INDEX gm_phrase_usage ON public.gm_option_phrase_use(phrase_id);
CREATE VIEW public.gm_option_dictionary_status AS
 SELECT d.id,d.phrase,d.first_seen,count(u.phrase_id) AS options,
   CASE WHEN count(u.phrase_id)>=2 THEN 'CANDIDATE'
        WHEN count(u.phrase_id)=1 THEN 'PENDING' ELSE 'INACTIVE' END AS status
 FROM public.gm_option_dictionary d LEFT JOIN public.gm_option_phrase_use u ON u.phrase_id=d.id
 GROUP BY d.id;
-- Votes are evidence only. Never turn conflicting translations into automatic approvals.
CREATE VIEW public.gm_option_dictionary_votes AS
 WITH votes AS (
   SELECT u.phrase_id,v.key AS lang,v.value AS translation,count(*) AS votes
   FROM public.gm_option_phrase_use u CROSS JOIN LATERAL jsonb_each_text(u.translations) v
   GROUP BY u.phrase_id,v.key,v.value
 )
 SELECT d.phrase,v.*, CASE WHEN count(*) OVER (PARTITION BY phrase_id,lang)>1
   THEN 'CONFLICT' WHEN votes>=2 THEN 'CANDIDATE' ELSE 'PENDING' END AS status
 FROM votes v JOIN public.gm_option_dictionary d ON d.id=v.phrase_id;
CREATE TABLE public.gm_option_phrase_queue (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, mall text NOT NULL, option_key text NOT NULL
);
-- Independent append-only notifications. The builder remains owner of gm_scan_changes.
CREATE FUNCTION public.gm_option_phrase_enqueue() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 INSERT INTO public.gm_option_phrase_queue(mall,option_key) VALUES(NEW.mall,NEW.key);
 RETURN NULL;
END $$;
CREATE TRIGGER gm_option_phrase_changed AFTER INSERT ON public.gm_scan_changes
 FOR EACH ROW WHEN (NEW.kind='OPTION' AND NEW.mall IN ('CPKR','ALKR'))
 EXECUTE FUNCTION public.gm_option_phrase_enqueue();
COMMIT;

-- Seed after releasing the trigger installation lock. Safe to repeat.
INSERT INTO public.gm_option_phrase_queue(mall,option_key)
SELECT DISTINCT mall_code,product_id||'_'||coalesce(vendor_item_id,'')
FROM public.gm_product_option
WHERE mall_code IN ('CPKR','ALKR') AND product_id IS NOT NULL AND coalesce(active_yn,'Y')='Y';
