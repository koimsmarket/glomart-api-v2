BEGIN;
ALTER TABLE gm_dispatch_payment
 ADD COLUMN IF NOT EXISTS transfer_profile bigint REFERENCES gm_dispatch_profile(id),
 ADD COLUMN IF NOT EXISTS bank text,
 ADD COLUMN IF NOT EXISTS account_last4 text;
DO $$
DECLARE old_rule text;
BEGIN
 IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='gm_dispatch_payment'::regclass AND conname='dispatch_method_v2') THEN
  SELECT conname INTO STRICT old_rule FROM pg_constraint WHERE conrelid='gm_dispatch_payment'::regclass
   AND contype='c' AND pg_get_constraintdef(oid) LIKE '%preferred%' AND pg_get_constraintdef(oid) LIKE '%MONEY%';
  EXECUTE format('ALTER TABLE gm_dispatch_payment DROP CONSTRAINT %I',old_rule);
  ALTER TABLE gm_dispatch_payment ADD CONSTRAINT dispatch_method_v2 CHECK (
   ((transfer_profile IS NULL AND bank IS NULL AND account_last4 IS NULL) OR
    (transfer_profile IS NOT NULL AND bank IS NOT NULL AND length(trim(bank)) BETWEEN 1 AND 24
     AND account_last4 IS NOT NULL AND account_last4 ~ '^[0-9]{4}$')) AND
   CASE preferred WHEN 'MONEY' THEN money_profile IS NOT NULL WHEN 'CARD' THEN card_profile IS NOT NULL
    WHEN 'TRANSFER' THEN transfer_profile IS NOT NULL ELSE preferred IS NULL AND money_profile IS NULL
    AND card_profile IS NULL AND transfer_profile IS NULL END);
 END IF;
END $$;
COMMIT;
