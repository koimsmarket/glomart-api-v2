-- 151_gm_smartfit_translation.sql
-- SmartFit translation assets: title and description only.
-- Manual execution or controlled migration runner; never execute on API boot.
-- No backfill, no translation jobs, no changes to existing tables.
BEGIN;

CREATE TABLE IF NOT EXISTS public.gm_smartfit_space_translation (
  space_id BIGINT PRIMARY KEY REFERENCES public.gm_smartfit_space(space_id) ON DELETE CASCADE,
  source_lang VARCHAR(10) NOT NULL,
  ko JSONB CHECK (ko IS NULL OR jsonb_typeof(ko) = 'object'),
  en JSONB CHECK (en IS NULL OR jsonb_typeof(en) = 'object'),
  zh JSONB CHECK (zh IS NULL OR jsonb_typeof(zh) = 'object'),
  vi JSONB CHECK (vi IS NULL OR jsonb_typeof(vi) = 'object'),
  ja JSONB CHECK (ja IS NULL OR jsonb_typeof(ja) = 'object'),
  tw JSONB CHECK (tw IS NULL OR jsonb_typeof(tw) = 'object'),
  th JSONB CHECK (th IS NULL OR jsonb_typeof(th) = 'object'),
  uz JSONB CHECK (uz IS NULL OR jsonb_typeof(uz) = 'object'),
  ne JSONB CHECK (ne IS NULL OR jsonb_typeof(ne) = 'object'),
  km JSONB CHECK (km IS NULL OR jsonb_typeof(km) = 'object'),
  id JSONB CHECK (id IS NULL OR jsonb_typeof(id) = 'object'),
  tl JSONB CHECK (tl IS NULL OR jsonb_typeof(tl) = 'object'),
  mn JSONB CHECK (mn IS NULL OR jsonb_typeof(mn) = 'object'),
  my JSONB CHECK (my IS NULL OR jsonb_typeof(my) = 'object'),
  kk JSONB CHECK (kk IS NULL OR jsonb_typeof(kk) = 'object'),
  si JSONB CHECK (si IS NULL OR jsonb_typeof(si) = 'object'),
  ru JSONB CHECK (ru IS NULL OR jsonb_typeof(ru) = 'object'),
  bn JSONB CHECK (bn IS NULL OR jsonb_typeof(bn) = 'object'),
  ur JSONB CHECK (ur IS NULL OR jsonb_typeof(ur) = 'object'),
  lo JSONB CHECK (lo IS NULL OR jsonb_typeof(lo) = 'object'),
  hi JSONB CHECK (hi IS NULL OR jsonb_typeof(hi) = 'object'),
  tr JSONB CHECK (tr IS NULL OR jsonb_typeof(tr) = 'object'),
  fa JSONB CHECK (fa IS NULL OR jsonb_typeof(fa) = 'object'),
  es JSONB CHECK (es IS NULL OR jsonb_typeof(es) = 'object'),
  fr JSONB CHECK (fr IS NULL OR jsonb_typeof(fr) = 'object'),
  translation_engines JSONB NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(translation_engines) = 'object')
);

CREATE TABLE IF NOT EXISTS public.gm_smartfit_template_translation (
  template_id BIGINT PRIMARY KEY REFERENCES public.gm_smartfit_template(template_id) ON DELETE CASCADE,
  source_lang VARCHAR(10) NOT NULL,
  ko JSONB CHECK (ko IS NULL OR jsonb_typeof(ko) = 'object'),
  en JSONB CHECK (en IS NULL OR jsonb_typeof(en) = 'object'),
  zh JSONB CHECK (zh IS NULL OR jsonb_typeof(zh) = 'object'),
  vi JSONB CHECK (vi IS NULL OR jsonb_typeof(vi) = 'object'),
  ja JSONB CHECK (ja IS NULL OR jsonb_typeof(ja) = 'object'),
  tw JSONB CHECK (tw IS NULL OR jsonb_typeof(tw) = 'object'),
  th JSONB CHECK (th IS NULL OR jsonb_typeof(th) = 'object'),
  uz JSONB CHECK (uz IS NULL OR jsonb_typeof(uz) = 'object'),
  ne JSONB CHECK (ne IS NULL OR jsonb_typeof(ne) = 'object'),
  km JSONB CHECK (km IS NULL OR jsonb_typeof(km) = 'object'),
  id JSONB CHECK (id IS NULL OR jsonb_typeof(id) = 'object'),
  tl JSONB CHECK (tl IS NULL OR jsonb_typeof(tl) = 'object'),
  mn JSONB CHECK (mn IS NULL OR jsonb_typeof(mn) = 'object'),
  my JSONB CHECK (my IS NULL OR jsonb_typeof(my) = 'object'),
  kk JSONB CHECK (kk IS NULL OR jsonb_typeof(kk) = 'object'),
  si JSONB CHECK (si IS NULL OR jsonb_typeof(si) = 'object'),
  ru JSONB CHECK (ru IS NULL OR jsonb_typeof(ru) = 'object'),
  bn JSONB CHECK (bn IS NULL OR jsonb_typeof(bn) = 'object'),
  ur JSONB CHECK (ur IS NULL OR jsonb_typeof(ur) = 'object'),
  lo JSONB CHECK (lo IS NULL OR jsonb_typeof(lo) = 'object'),
  hi JSONB CHECK (hi IS NULL OR jsonb_typeof(hi) = 'object'),
  tr JSONB CHECK (tr IS NULL OR jsonb_typeof(tr) = 'object'),
  fa JSONB CHECK (fa IS NULL OR jsonb_typeof(fa) = 'object'),
  es JSONB CHECK (es IS NULL OR jsonb_typeof(es) = 'object'),
  fr JSONB CHECK (fr IS NULL OR jsonb_typeof(fr) = 'object'),
  translation_engines JSONB NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(translation_engines) = 'object')
);

COMMIT;
