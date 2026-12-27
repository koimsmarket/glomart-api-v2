BEGIN;
SET LOCAL lock_timeout='3s';
-- NOTIFY is delivered only after commit. The durable queue remains authoritative.
CREATE OR REPLACE FUNCTION gm_dispatch_wakeup() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF TG_TABLE_NAME='gm_dispatch_auto' THEN
  PERFORM pg_notify('gm_dispatch_live','attention:'||NEW.work_id::text);
 ELSIF TG_TABLE_NAME='gm_dispatch_assignment' THEN
  PERFORM pg_notify('gm_dispatch_live','assign:'||NEW.work_id::text);
 ELSIF TG_ARGV[0]='paid' THEN
  IF TG_OP='UPDATE' AND upper(trim(OLD.payment_status)) IN ('PAID','PAYMENT_COMPLETE','PAYMENT_COMPLETED','COMPLETED','COMPLETE','DONE','SUCCESS','SETTLED') THEN RETURN NEW; END IF;
  PERFORM pg_notify('gm_dispatch_live','paid:'||NEW.order_no);
 ELSIF NEW.customer_status IS DISTINCT FROM OLD.customer_status AND upper(NEW.customer_status) LIKE 'CANCEL%' THEN
  PERFORM pg_notify('gm_dispatch_live','cancel:'||NEW.order_no);
 END IF;
 RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS gm_dispatch_on_paid ON gm_order;
CREATE TRIGGER gm_dispatch_on_paid AFTER INSERT OR UPDATE OF payment_status ON gm_order
 FOR EACH ROW WHEN (upper(trim(NEW.payment_status)) IN ('PAID','PAYMENT_COMPLETE','PAYMENT_COMPLETED','COMPLETED','COMPLETE','DONE','SUCCESS','SETTLED'))
 EXECUTE FUNCTION gm_dispatch_wakeup('paid');
DROP TRIGGER IF EXISTS gm_dispatch_on_assign ON gm_dispatch_assignment;
CREATE TRIGGER gm_dispatch_on_assign AFTER INSERT OR UPDATE OF member_id,shop ON gm_dispatch_assignment FOR EACH ROW EXECUTE FUNCTION gm_dispatch_wakeup();
DROP TRIGGER IF EXISTS gm_dispatch_on_cancel ON gm_order;
CREATE TRIGGER gm_dispatch_on_cancel AFTER UPDATE OF customer_status ON gm_order FOR EACH ROW EXECUTE FUNCTION gm_dispatch_wakeup();
DROP TRIGGER IF EXISTS gm_dispatch_on_hold ON gm_dispatch_auto;
CREATE TRIGGER gm_dispatch_on_hold AFTER UPDATE OF held,note ON gm_dispatch_auto
 FOR EACH ROW WHEN (OLD.note IS DISTINCT FROM NEW.note OR OLD.held IS DISTINCT FROM NEW.held)
 EXECUTE FUNCTION gm_dispatch_wakeup();
COMMIT;
