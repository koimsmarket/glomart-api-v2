CREATE TABLE IF NOT EXISTS gm_shop_keyword_boost (
 shop text NOT NULL CHECK(shop ~ '^AG[0-9]{6,16}$'),
 keyword text NOT NULL CHECK(length(keyword) BETWEEN 1 AND 80),
 kind text NOT NULL CHECK(kind IN ('product','smartfit')),
 target_id text NOT NULL CHECK(target_id ~ '^[0-9]{1,20}$'),
 enabled boolean NOT NULL DEFAULT true,
 created_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(shop,keyword,kind,target_id)
);
ALTER TABLE gm_shop_keyword_boost ADD COLUMN IF NOT EXISTS priority integer;
