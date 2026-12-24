DO $$ BEGIN
  SET LOCAL lock_timeout='2s';
  ALTER TABLE gm_auto_order_item ADD COLUMN IF NOT EXISTS product_url text;
END $$;
