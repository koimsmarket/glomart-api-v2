-- One shared entitlement per engine for Guppy text and translated calls.
-- Absence means inherit. CONDITION remains closed until usage metering is enabled.
CREATE TABLE IF NOT EXISTS gm_guppy_translation_policy (
 member_id text NOT NULL REFERENCES gm_member(member_id) ON DELETE CASCADE,
 engine text NOT NULL CHECK(engine IN ('offline','online','advanced')),
 mode text NOT NULL CHECK(mode IN ('OFF','FREE','CONDITION')),
 minutes_limit integer CHECK(minutes_limit > 0),
 tokens_limit integer CHECK(tokens_limit > 0),
 updated_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(member_id,engine),
 CHECK ((mode='CONDITION') = (minutes_limit IS NOT NULL OR tokens_limit IS NOT NULL))
);
-- Planned options only. UNKNOWN must never be classified as KR.
CREATE TABLE IF NOT EXISTS gm_guppy_translation_funding (
 engine text NOT NULL CHECK(engine IN ('online','advanced')),
 ip_region text NOT NULL CHECK(ip_region IN ('KR','NON_KR','ANY')),
 method text NOT NULL CHECK(method IN ('POINTS','AD','GOOGLE_PLAY')),
 enabled boolean NOT NULL DEFAULT false,
 PRIMARY KEY(engine,ip_region,method),
 CHECK ((engine='online' AND (ip_region='KR' AND method IN ('POINTS','AD')
          OR ip_region='NON_KR' AND method='AD'))
        OR (engine='advanced' AND ip_region='ANY' AND method='GOOGLE_PLAY'))
);
INSERT INTO gm_guppy_translation_funding(engine,ip_region,method) VALUES
 ('online','KR','POINTS'),('online','KR','AD'),('online','NON_KR','AD'),
 ('advanced','ANY','GOOGLE_PLAY') ON CONFLICT DO NOTHING;

CREATE TABLE IF NOT EXISTS gm_guppy_translation_usage (
 event_id text PRIMARY KEY,
 member_id text NOT NULL REFERENCES gm_member(member_id) ON DELETE CASCADE,
 engine text NOT NULL CHECK(engine IN ('offline','online','advanced')),
 feature text NOT NULL CHECK(feature IN ('text','call')),
 seconds_used integer NOT NULL DEFAULT 0 CHECK(seconds_used>=0),
 tokens_used integer NOT NULL DEFAULT 0 CHECK(tokens_used>=0),
 recorded_at timestamptz NOT NULL DEFAULT now(),
 CHECK(seconds_used>0 OR tokens_used>0)
);
CREATE INDEX IF NOT EXISTS gm_guppy_usage_by_member ON gm_guppy_translation_usage(member_id,engine,recorded_at);

