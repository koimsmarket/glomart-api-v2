-- GM_SF_TRANSLATION V002: 25 language TEXT columns per field.
-- Manual execution; existing migration runner can install on a fresh database.
-- Supports V001 JSONB layout without losing title/description data.
BEGIN;
DO $$ BEGIN
  IF current_database() <> 'postgres' THEN
    RAISE EXCEPTION 'Wrong database: expected postgres, got %', current_database();
  END IF;
END $$;

CREATE TABLE IF NOT EXISTS public.gm_smartfit_space_translation (
  space_id BIGINT PRIMARY KEY REFERENCES public.gm_smartfit_space(space_id) ON DELETE CASCADE,
  source_lang VARCHAR(10) NOT NULL,
  title_ko TEXT,
  title_en TEXT,
  title_zh TEXT,
  title_vi TEXT,
  title_ja TEXT,
  title_tw TEXT,
  title_th TEXT,
  title_uz TEXT,
  title_ne TEXT,
  title_km TEXT,
  title_id TEXT,
  title_tl TEXT,
  title_mn TEXT,
  title_my TEXT,
  title_kk TEXT,
  title_si TEXT,
  title_ru TEXT,
  title_bn TEXT,
  title_ur TEXT,
  title_lo TEXT,
  title_hi TEXT,
  title_tr TEXT,
  title_fa TEXT,
  title_es TEXT,
  title_fr TEXT,
  description_ko TEXT,
  description_en TEXT,
  description_zh TEXT,
  description_vi TEXT,
  description_ja TEXT,
  description_tw TEXT,
  description_th TEXT,
  description_uz TEXT,
  description_ne TEXT,
  description_km TEXT,
  description_id TEXT,
  description_tl TEXT,
  description_mn TEXT,
  description_my TEXT,
  description_kk TEXT,
  description_si TEXT,
  description_ru TEXT,
  description_bn TEXT,
  description_ur TEXT,
  description_lo TEXT,
  description_hi TEXT,
  description_tr TEXT,
  description_fa TEXT,
  description_es TEXT,
  description_fr TEXT,
  translation_engines JSONB NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(translation_engines) = 'object')
);
ALTER TABLE public.gm_smartfit_space_translation
  ADD COLUMN IF NOT EXISTS title_ko TEXT,
  ADD COLUMN IF NOT EXISTS title_en TEXT,
  ADD COLUMN IF NOT EXISTS title_zh TEXT,
  ADD COLUMN IF NOT EXISTS title_vi TEXT,
  ADD COLUMN IF NOT EXISTS title_ja TEXT,
  ADD COLUMN IF NOT EXISTS title_tw TEXT,
  ADD COLUMN IF NOT EXISTS title_th TEXT,
  ADD COLUMN IF NOT EXISTS title_uz TEXT,
  ADD COLUMN IF NOT EXISTS title_ne TEXT,
  ADD COLUMN IF NOT EXISTS title_km TEXT,
  ADD COLUMN IF NOT EXISTS title_id TEXT,
  ADD COLUMN IF NOT EXISTS title_tl TEXT,
  ADD COLUMN IF NOT EXISTS title_mn TEXT,
  ADD COLUMN IF NOT EXISTS title_my TEXT,
  ADD COLUMN IF NOT EXISTS title_kk TEXT,
  ADD COLUMN IF NOT EXISTS title_si TEXT,
  ADD COLUMN IF NOT EXISTS title_ru TEXT,
  ADD COLUMN IF NOT EXISTS title_bn TEXT,
  ADD COLUMN IF NOT EXISTS title_ur TEXT,
  ADD COLUMN IF NOT EXISTS title_lo TEXT,
  ADD COLUMN IF NOT EXISTS title_hi TEXT,
  ADD COLUMN IF NOT EXISTS title_tr TEXT,
  ADD COLUMN IF NOT EXISTS title_fa TEXT,
  ADD COLUMN IF NOT EXISTS title_es TEXT,
  ADD COLUMN IF NOT EXISTS title_fr TEXT,
  ADD COLUMN IF NOT EXISTS description_ko TEXT,
  ADD COLUMN IF NOT EXISTS description_en TEXT,
  ADD COLUMN IF NOT EXISTS description_zh TEXT,
  ADD COLUMN IF NOT EXISTS description_vi TEXT,
  ADD COLUMN IF NOT EXISTS description_ja TEXT,
  ADD COLUMN IF NOT EXISTS description_tw TEXT,
  ADD COLUMN IF NOT EXISTS description_th TEXT,
  ADD COLUMN IF NOT EXISTS description_uz TEXT,
  ADD COLUMN IF NOT EXISTS description_ne TEXT,
  ADD COLUMN IF NOT EXISTS description_km TEXT,
  ADD COLUMN IF NOT EXISTS description_id TEXT,
  ADD COLUMN IF NOT EXISTS description_tl TEXT,
  ADD COLUMN IF NOT EXISTS description_mn TEXT,
  ADD COLUMN IF NOT EXISTS description_my TEXT,
  ADD COLUMN IF NOT EXISTS description_kk TEXT,
  ADD COLUMN IF NOT EXISTS description_si TEXT,
  ADD COLUMN IF NOT EXISTS description_ru TEXT,
  ADD COLUMN IF NOT EXISTS description_bn TEXT,
  ADD COLUMN IF NOT EXISTS description_ur TEXT,
  ADD COLUMN IF NOT EXISTS description_lo TEXT,
  ADD COLUMN IF NOT EXISTS description_hi TEXT,
  ADD COLUMN IF NOT EXISTS description_tr TEXT,
  ADD COLUMN IF NOT EXISTS description_fa TEXT,
  ADD COLUMN IF NOT EXISTS description_es TEXT,
  ADD COLUMN IF NOT EXISTS description_fr TEXT;
DO $upgrade$
DECLARE lang text; invalid_count bigint;
BEGIN
  FOREACH lang IN ARRAY ARRAY['ko','en','zh','vi','ja','tw','th','uz','ne','km','id','tl','mn','my','kk','si','ru','bn','ur','lo','hi','tr','fa','es','fr'] LOOP
    IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='gm_smartfit_space_translation' AND column_name=lang AND data_type='jsonb') THEN
      -- Refuse unexpected keys or types rather than silently discard data.
      IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='gm_smartfit_space_translation' AND column_name IN ('title_'||lang,'description_'||lang) AND data_type<>'text') THEN
        RAISE EXCEPTION 'Unexpected target column type: %', lang;
      END IF;
      EXECUTE format('SELECT count(*) FROM public.gm_smartfit_space_translation WHERE %1$I IS NOT NULL AND (jsonb_typeof(%1$I) <> ''object'' OR (%1$I - ''title'' - ''description'') <> ''{}''::jsonb OR COALESCE(jsonb_typeof(%1$I->''title''),''null'') NOT IN (''string'',''null'') OR COALESCE(jsonb_typeof(%1$I->''description''),''null'') NOT IN (''string'',''null''))',lang) INTO STRICT invalid_count;
      IF invalid_count > 0 THEN RAISE EXCEPTION 'Unexpected legacy translation payload: %',lang; END IF;
      EXECUTE format('SELECT count(*) FROM public.gm_smartfit_space_translation WHERE (%2$I IS NOT NULL AND %1$I->>''title'' IS NOT NULL AND %2$I IS DISTINCT FROM %1$I->>''title'') OR (%3$I IS NOT NULL AND %1$I->>''description'' IS NOT NULL AND %3$I IS DISTINCT FROM %1$I->>''description'')',lang,'title_'||lang,'description_'||lang) INTO STRICT invalid_count;
      IF invalid_count > 0 THEN RAISE EXCEPTION 'Conflicting legacy translation: %',lang; END IF;
      EXECUTE format('UPDATE public.gm_smartfit_space_translation SET %2$I=COALESCE(%2$I,%1$I->>''title''), %3$I=COALESCE(%3$I,%1$I->>''description'') WHERE %1$I IS NOT NULL',lang,'title_'||lang,'description_'||lang);
      EXECUTE format('ALTER TABLE public.gm_smartfit_space_translation DROP COLUMN %I',lang);
    END IF;
  END LOOP;
END $upgrade$;
DO $$ BEGIN
  IF (SELECT count(*) FROM information_schema.columns WHERE table_schema='public' AND table_name='gm_smartfit_space_translation') <> 53 OR
     (SELECT count(*) FROM information_schema.columns WHERE table_schema='public' AND table_name='gm_smartfit_space_translation' AND data_type='text' AND column_name IN ('title_ko','title_en','title_zh','title_vi','title_ja','title_tw','title_th','title_uz','title_ne','title_km','title_id','title_tl','title_mn','title_my','title_kk','title_si','title_ru','title_bn','title_ur','title_lo','title_hi','title_tr','title_fa','title_es','title_fr','description_ko','description_en','description_zh','description_vi','description_ja','description_tw','description_th','description_uz','description_ne','description_km','description_id','description_tl','description_mn','description_my','description_kk','description_si','description_ru','description_bn','description_ur','description_lo','description_hi','description_tr','description_fa','description_es','description_fr')) <> 50 THEN
    RAISE EXCEPTION 'Unexpected final schema: gm_smartfit_space_translation';
  END IF;
END $$;

CREATE TABLE IF NOT EXISTS public.gm_smartfit_template_translation (
  template_id BIGINT PRIMARY KEY REFERENCES public.gm_smartfit_template(template_id) ON DELETE CASCADE,
  source_lang VARCHAR(10) NOT NULL,
  title_ko TEXT,
  title_en TEXT,
  title_zh TEXT,
  title_vi TEXT,
  title_ja TEXT,
  title_tw TEXT,
  title_th TEXT,
  title_uz TEXT,
  title_ne TEXT,
  title_km TEXT,
  title_id TEXT,
  title_tl TEXT,
  title_mn TEXT,
  title_my TEXT,
  title_kk TEXT,
  title_si TEXT,
  title_ru TEXT,
  title_bn TEXT,
  title_ur TEXT,
  title_lo TEXT,
  title_hi TEXT,
  title_tr TEXT,
  title_fa TEXT,
  title_es TEXT,
  title_fr TEXT,
  description_ko TEXT,
  description_en TEXT,
  description_zh TEXT,
  description_vi TEXT,
  description_ja TEXT,
  description_tw TEXT,
  description_th TEXT,
  description_uz TEXT,
  description_ne TEXT,
  description_km TEXT,
  description_id TEXT,
  description_tl TEXT,
  description_mn TEXT,
  description_my TEXT,
  description_kk TEXT,
  description_si TEXT,
  description_ru TEXT,
  description_bn TEXT,
  description_ur TEXT,
  description_lo TEXT,
  description_hi TEXT,
  description_tr TEXT,
  description_fa TEXT,
  description_es TEXT,
  description_fr TEXT,
  translation_engines JSONB NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(translation_engines) = 'object')
);
ALTER TABLE public.gm_smartfit_template_translation
  ADD COLUMN IF NOT EXISTS title_ko TEXT,
  ADD COLUMN IF NOT EXISTS title_en TEXT,
  ADD COLUMN IF NOT EXISTS title_zh TEXT,
  ADD COLUMN IF NOT EXISTS title_vi TEXT,
  ADD COLUMN IF NOT EXISTS title_ja TEXT,
  ADD COLUMN IF NOT EXISTS title_tw TEXT,
  ADD COLUMN IF NOT EXISTS title_th TEXT,
  ADD COLUMN IF NOT EXISTS title_uz TEXT,
  ADD COLUMN IF NOT EXISTS title_ne TEXT,
  ADD COLUMN IF NOT EXISTS title_km TEXT,
  ADD COLUMN IF NOT EXISTS title_id TEXT,
  ADD COLUMN IF NOT EXISTS title_tl TEXT,
  ADD COLUMN IF NOT EXISTS title_mn TEXT,
  ADD COLUMN IF NOT EXISTS title_my TEXT,
  ADD COLUMN IF NOT EXISTS title_kk TEXT,
  ADD COLUMN IF NOT EXISTS title_si TEXT,
  ADD COLUMN IF NOT EXISTS title_ru TEXT,
  ADD COLUMN IF NOT EXISTS title_bn TEXT,
  ADD COLUMN IF NOT EXISTS title_ur TEXT,
  ADD COLUMN IF NOT EXISTS title_lo TEXT,
  ADD COLUMN IF NOT EXISTS title_hi TEXT,
  ADD COLUMN IF NOT EXISTS title_tr TEXT,
  ADD COLUMN IF NOT EXISTS title_fa TEXT,
  ADD COLUMN IF NOT EXISTS title_es TEXT,
  ADD COLUMN IF NOT EXISTS title_fr TEXT,
  ADD COLUMN IF NOT EXISTS description_ko TEXT,
  ADD COLUMN IF NOT EXISTS description_en TEXT,
  ADD COLUMN IF NOT EXISTS description_zh TEXT,
  ADD COLUMN IF NOT EXISTS description_vi TEXT,
  ADD COLUMN IF NOT EXISTS description_ja TEXT,
  ADD COLUMN IF NOT EXISTS description_tw TEXT,
  ADD COLUMN IF NOT EXISTS description_th TEXT,
  ADD COLUMN IF NOT EXISTS description_uz TEXT,
  ADD COLUMN IF NOT EXISTS description_ne TEXT,
  ADD COLUMN IF NOT EXISTS description_km TEXT,
  ADD COLUMN IF NOT EXISTS description_id TEXT,
  ADD COLUMN IF NOT EXISTS description_tl TEXT,
  ADD COLUMN IF NOT EXISTS description_mn TEXT,
  ADD COLUMN IF NOT EXISTS description_my TEXT,
  ADD COLUMN IF NOT EXISTS description_kk TEXT,
  ADD COLUMN IF NOT EXISTS description_si TEXT,
  ADD COLUMN IF NOT EXISTS description_ru TEXT,
  ADD COLUMN IF NOT EXISTS description_bn TEXT,
  ADD COLUMN IF NOT EXISTS description_ur TEXT,
  ADD COLUMN IF NOT EXISTS description_lo TEXT,
  ADD COLUMN IF NOT EXISTS description_hi TEXT,
  ADD COLUMN IF NOT EXISTS description_tr TEXT,
  ADD COLUMN IF NOT EXISTS description_fa TEXT,
  ADD COLUMN IF NOT EXISTS description_es TEXT,
  ADD COLUMN IF NOT EXISTS description_fr TEXT;
DO $upgrade$
DECLARE lang text; invalid_count bigint;
BEGIN
  FOREACH lang IN ARRAY ARRAY['ko','en','zh','vi','ja','tw','th','uz','ne','km','id','tl','mn','my','kk','si','ru','bn','ur','lo','hi','tr','fa','es','fr'] LOOP
    IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='gm_smartfit_template_translation' AND column_name=lang AND data_type='jsonb') THEN
      -- Refuse unexpected keys or types rather than silently discard data.
      IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='gm_smartfit_template_translation' AND column_name IN ('title_'||lang,'description_'||lang) AND data_type<>'text') THEN
        RAISE EXCEPTION 'Unexpected target column type: %', lang;
      END IF;
      EXECUTE format('SELECT count(*) FROM public.gm_smartfit_template_translation WHERE %1$I IS NOT NULL AND (jsonb_typeof(%1$I) <> ''object'' OR (%1$I - ''title'' - ''description'') <> ''{}''::jsonb OR COALESCE(jsonb_typeof(%1$I->''title''),''null'') NOT IN (''string'',''null'') OR COALESCE(jsonb_typeof(%1$I->''description''),''null'') NOT IN (''string'',''null''))',lang) INTO STRICT invalid_count;
      IF invalid_count > 0 THEN RAISE EXCEPTION 'Unexpected legacy translation payload: %',lang; END IF;
      EXECUTE format('SELECT count(*) FROM public.gm_smartfit_template_translation WHERE (%2$I IS NOT NULL AND %1$I->>''title'' IS NOT NULL AND %2$I IS DISTINCT FROM %1$I->>''title'') OR (%3$I IS NOT NULL AND %1$I->>''description'' IS NOT NULL AND %3$I IS DISTINCT FROM %1$I->>''description'')',lang,'title_'||lang,'description_'||lang) INTO STRICT invalid_count;
      IF invalid_count > 0 THEN RAISE EXCEPTION 'Conflicting legacy translation: %',lang; END IF;
      EXECUTE format('UPDATE public.gm_smartfit_template_translation SET %2$I=COALESCE(%2$I,%1$I->>''title''), %3$I=COALESCE(%3$I,%1$I->>''description'') WHERE %1$I IS NOT NULL',lang,'title_'||lang,'description_'||lang);
      EXECUTE format('ALTER TABLE public.gm_smartfit_template_translation DROP COLUMN %I',lang);
    END IF;
  END LOOP;
END $upgrade$;
DO $$ BEGIN
  IF (SELECT count(*) FROM information_schema.columns WHERE table_schema='public' AND table_name='gm_smartfit_template_translation') <> 53 OR
     (SELECT count(*) FROM information_schema.columns WHERE table_schema='public' AND table_name='gm_smartfit_template_translation' AND data_type='text' AND column_name IN ('title_ko','title_en','title_zh','title_vi','title_ja','title_tw','title_th','title_uz','title_ne','title_km','title_id','title_tl','title_mn','title_my','title_kk','title_si','title_ru','title_bn','title_ur','title_lo','title_hi','title_tr','title_fa','title_es','title_fr','description_ko','description_en','description_zh','description_vi','description_ja','description_tw','description_th','description_uz','description_ne','description_km','description_id','description_tl','description_mn','description_my','description_kk','description_si','description_ru','description_bn','description_ur','description_lo','description_hi','description_tr','description_fa','description_es','description_fr')) <> 50 THEN
    RAISE EXCEPTION 'Unexpected final schema: gm_smartfit_template_translation';
  END IF;
END $$;

COMMIT;
