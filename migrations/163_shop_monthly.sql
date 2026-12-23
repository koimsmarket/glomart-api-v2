BEGIN;
-- Only reviewed commission lines belong in this ledger. No buyer rewards or shipping.
CREATE TABLE IF NOT EXISTS gm_shop_commission_line(
 order_no text NOT NULL REFERENCES gm_order(order_no),
 line_id text NOT NULL,
 kind text NOT NULL CHECK(kind IN ('margin','smartfit','step1','step2','step3','step4','step5')),
 recipient text NOT NULL REFERENCES gm_member(member_id),
 amount bigint NOT NULL CHECK(amount>0),
 earned_month date NOT NULL CHECK(extract(day FROM earned_month)=1),
 PRIMARY KEY(order_no,line_id,kind)
);
CREATE INDEX IF NOT EXISTS gm_shop_commission_payee ON gm_shop_commission_line(recipient,earned_month);
CREATE TABLE IF NOT EXISTS gm_shop_withdrawal(
 recipient text NOT NULL REFERENCES gm_member(member_id),
 request_id uuid NOT NULL,
 method text NOT NULL CHECK(method IN ('cash','gpay')),
 amount bigint NOT NULL CHECK(amount>0),
 flexible_used bigint NOT NULL CHECK(flexible_used BETWEEN 0 AND amount),
 state text NOT NULL DEFAULT 'requested' CHECK(state IN ('requested','paid','rejected')),
 requested_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 resolved_at timestamptz,
 receipt text UNIQUE,
 PRIMARY KEY(recipient,request_id),
 CHECK(method='cash' OR flexible_used=amount),
 CHECK((state='paid')=(receipt IS NOT NULL))
);
CREATE TABLE IF NOT EXISTS gm_shop_monthly_settlement(
 recipient text NOT NULL REFERENCES gm_member(member_id),
 period date NOT NULL CHECK(extract(day FROM period)=1),
 seller_kind text NOT NULL CHECK(seller_kind IN ('business','individual')),
 total bigint NOT NULL CHECK(total>0),
 tax_basis text NOT NULL CHECK(tax_basis IN ('withheld','not_subject','small_exempt')),
 review_id text NOT NULL CHECK(length(trim(review_id))>0),
 income_tax bigint NOT NULL CHECK(income_tax>=0),
 local_tax bigint NOT NULL CHECK(local_tax>=0),
 gpay_eligible boolean NOT NULL,
 withdrawable bigint NOT NULL CHECK(withdrawable>=0),
 points bigint NOT NULL CHECK(points>=0),
 point_tx bigint UNIQUE REFERENCES gm_point_transaction(transaction_id),
 closed_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(recipient,period),
 CHECK(total=income_tax+local_tax+withdrawable+points),
 CHECK((tax_basis='withheld' AND income_tax>0) OR (tax_basis<>'withheld' AND income_tax=0 AND local_tax=0)),
 policy_snapshot jsonb NOT NULL,
 tax_profile text NOT NULL,
 CHECK(seller_kind='individual' OR (NOT gpay_eligible AND points=0)),
 CHECK((points=0)=(point_tx IS NULL))
);
CREATE OR REPLACE FUNCTION gm_check_open_commission() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF TG_OP='UPDATE' THEN RAISE EXCEPTION 'replace open commission via delete/insert'; END IF;
 IF TG_OP='DELETE' THEN
  PERFORM 1 FROM gm_member WHERE member_id=OLD.recipient FOR UPDATE;
  IF EXISTS(SELECT 1 FROM gm_shop_monthly_settlement WHERE recipient=OLD.recipient AND period=OLD.earned_month) THEN RAISE EXCEPTION 'closed settlement'; END IF;
  RETURN OLD;
 END IF;
 PERFORM 1 FROM gm_member WHERE member_id=NEW.recipient FOR UPDATE;
 IF EXISTS(SELECT 1 FROM gm_shop_monthly_settlement WHERE recipient=NEW.recipient AND period=NEW.earned_month) THEN RAISE EXCEPTION 'closed settlement'; END IF;
 RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS gm_check_open_commission_trg ON gm_shop_commission_line;
CREATE TRIGGER gm_check_open_commission_trg BEFORE INSERT OR UPDATE OR DELETE ON gm_shop_commission_line
 FOR EACH ROW EXECUTE FUNCTION gm_check_open_commission();
COMMIT;
