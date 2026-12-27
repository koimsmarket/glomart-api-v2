CREATE TABLE IF NOT EXISTS gm_detail_block_translation (
 id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
 mall_code text NOT NULL, product_id text NOT NULL, code text NOT NULL,
 source_text text NOT NULL, translations jsonb NOT NULL DEFAULT '{}',
 UNIQUE(mall_code,code)
);
CREATE INDEX IF NOT EXISTS gm_detail_blocks_product ON gm_detail_block_translation(mall_code,product_id);
CREATE TABLE IF NOT EXISTS gm_detail_block_scan (
 mall_code text PRIMARY KEY, last_pid text NOT NULL DEFAULT '', done boolean NOT NULL DEFAULT false
);
INSERT INTO gm_detail_block_scan(mall_code) VALUES ('CPKR'),('ALKR') ON CONFLICT DO NOTHING;
