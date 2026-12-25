BEGIN;
UPDATE gm_dispatch_policy SET enabled=false,revision=revision+1;
DROP TRIGGER IF EXISTS gm_dispatch_paid ON gm_order;
DELETE FROM gm_dispatch_presence;
-- Preserve assignments and evidence for manual reconciliation.
COMMIT;
