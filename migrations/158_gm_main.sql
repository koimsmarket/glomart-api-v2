BEGIN;
-- Market = selected storefront. Keep reported search country separate.
CREATE TABLE IF NOT EXISTS gm_main_detail (
 search_id bigint NOT NULL,
 product_uid text NOT NULL,
 market text NOT NULL CHECK (market ~ '^[A-Z]{2}$'),
 lang text NOT NULL CHECK (lang ~ '^[a-z]{2}$'),
 reported_country text,
 shop text NOT NULL DEFAULT '' CHECK (shop ~ '^[A-Za-z0-9_-]{0,64}$'),
 opened_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(search_id, product_uid)
);
CREATE INDEX IF NOT EXISTS gm_main_detail_market ON gm_main_detail(market,shop,opened_at DESC);
CREATE OR REPLACE VIEW gm_main_candidates AS
 SELECT market,shop,lang,product_uid,count(*) AS detail_count,
 count(*) FILTER (WHERE opened_at>=now()-interval '30 days') AS recent_count,
 min(opened_at) AS first_opened_at,max(opened_at) AS last_opened_at
 FROM gm_main_detail GROUP BY market,shop,lang,product_uid;
-- Unique search impressions are independent of detail visits.
CREATE TABLE IF NOT EXISTS gm_main_impression (
 search_id bigint NOT NULL,
 product_uid text NOT NULL,
 seen_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(search_id,product_uid)
);
CREATE INDEX IF NOT EXISTS gm_main_impression_time ON gm_main_impression(seen_at);
CREATE TABLE IF NOT EXISTS gm_product_view_monthly (
 period_start date NOT NULL,
 market text NOT NULL,
 shop text NOT NULL,
 lang text NOT NULL,
 product_uid text NOT NULL,
 exposure_count bigint NOT NULL DEFAULT 0,
 visit_count bigint NOT NULL DEFAULT 0,
 PRIMARY KEY (period_start,market,shop,lang,product_uid)
);
CREATE TABLE IF NOT EXISTS gm_product_view_yearly
 (LIKE gm_product_view_monthly INCLUDING ALL);
-- Empty market/shop = shared. A more specific disabled row suppresses inheritance.
CREATE TABLE IF NOT EXISTS gm_main_display (
 market text NOT NULL DEFAULT '' CHECK (market='' OR market ~ '^[A-Z]{2}$'),
 shop text NOT NULL DEFAULT '' CHECK (shop ~ '^[A-Za-z0-9_-]{0,64}$'),
 section text NOT NULL CHECK (section IN ('recommended','new')),
 product_uid text NOT NULL,
 position integer NOT NULL DEFAULT 100 CHECK (position>=0),
 enabled boolean NOT NULL DEFAULT true,
 starts_at timestamptz NOT NULL DEFAULT now(),
 ends_at timestamptz,
 CHECK (ends_at IS NULL OR ends_at>starts_at),
 PRIMARY KEY (shop,market,section,product_uid)
);
COMMIT;