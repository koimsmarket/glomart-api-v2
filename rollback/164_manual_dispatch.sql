-- Stop the dispatch application and reconcile all open jobs first.
-- Keep completed orders intact. Do not restore the unguarded runner.
BEGIN;
LOCK TABLE gm_dispatch_grant,gm_dispatch_profile,gm_dispatch_job,gm_dispatch_log IN ACCESS EXCLUSIVE MODE;
DO $$
BEGIN
 IF EXISTS (SELECT 1 FROM gm_dispatch_job WHERE state IN ('CHECKING','VERIFY')) THEN
  RAISE EXCEPTION 'Resolve manual dispatch jobs before rollback';
 END IF;
END $$;
CREATE SCHEMA gm_dispatch_164_archive;
ALTER TABLE gm_dispatch_log SET SCHEMA gm_dispatch_164_archive;
ALTER TABLE gm_dispatch_job SET SCHEMA gm_dispatch_164_archive;
ALTER TABLE gm_dispatch_profile SET SCHEMA gm_dispatch_164_archive;
ALTER TABLE gm_dispatch_grant SET SCHEMA gm_dispatch_164_archive;
COMMIT;
