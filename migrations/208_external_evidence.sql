-- Apply before enabling the external order form. No issuer or network access.
CREATE TABLE IF NOT EXISTS public.gm_external_evidence (
 order_no text PRIMARY KEY REFERENCES public.gm_order(order_no),
 issuer text NOT NULL DEFAULT 'GLOMART' CHECK(issuer='GLOMART'),
 kind text NOT NULL CHECK(kind IN ('income','expense','invoice','none')),
 sealed text,
 finalized boolean NOT NULL DEFAULT false,
 created_at timestamptz NOT NULL DEFAULT now(),
 CHECK ((kind='none')=(sealed IS NULL))
);
ALTER TABLE public.gm_external_evidence ADD COLUMN IF NOT EXISTS issuer text NOT NULL DEFAULT 'GLOMART' CHECK(issuer='GLOMART');
CREATE INDEX IF NOT EXISTS gm_evidence_recent ON public.gm_external_evidence(created_at DESC,order_no DESC) WHERE finalized;
CREATE TABLE IF NOT EXISTS public.gm_external_evidence_adjustment (
 order_no text NOT NULL REFERENCES public.gm_external_evidence(order_no),
 event_id text NOT NULL,
 action text NOT NULL CHECK(action IN ('PARTIAL','FULL','VOID','REVIEW')),
 amount bigint NOT NULL CHECK(amount>=0),
 created_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(order_no,event_id)
);
-- The ledger reports cumulative refunded cash, never a quote or restored points.
CREATE OR REPLACE FUNCTION public.gm_evidence_on_order() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
 paid bigint := coalesce(NEW.actual_payment_amount,0);
 refunded bigint := coalesce(NEW.refund_amount,0);
 previous bigint;
 status text := upper(coalesce(NEW.customer_status,''));
 evt text;
 op text;
 delta bigint := 0;
BEGIN
 IF status NOT IN ('CANCEL_COMPLETED','CANCEL_PARTIAL_COMPLETED') THEN RETURN NEW; END IF;
 IF NOT EXISTS(SELECT FROM public.gm_external_evidence WHERE order_no=NEW.order_no AND finalized AND kind<>'none') THEN RETURN NEW; END IF;
 SELECT coalesce(sum(amount),0) INTO previous FROM public.gm_external_evidence_adjustment WHERE order_no=NEW.order_no AND action IN ('PARTIAL','FULL');
 IF paid=0 AND status='CANCEL_COMPLETED' AND upper(coalesce(NEW.payment_status,'')) NOT IN ('PAID','REFUNDED') AND refunded=0 THEN
   op:='VOID';
 ELSIF upper(coalesce(NEW.refund_status,''))<>'COMPLETED' OR NEW.refund_completed_at IS NULL THEN
   RETURN NEW;
 ELSIF refunded<=0 OR refunded>paid OR refunded<previous OR (status='CANCEL_COMPLETED' AND refunded<>paid) THEN
   op:='REVIEW';
 ELSIF refunded=previous THEN RETURN NEW;
 ELSE
   delta:=refunded-previous;
   op:=CASE WHEN refunded=paid THEN 'FULL' ELSE 'PARTIAL' END;
 END IF;
 evt:=op||':'||refunded;
 INSERT INTO public.gm_external_evidence_adjustment(order_no,event_id,action,amount)
 VALUES(NEW.order_no,evt,op,delta) ON CONFLICT DO NOTHING;
 RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS gm_evidence_changed ON public.gm_order;
CREATE TRIGGER gm_evidence_changed AFTER UPDATE OF customer_status,refund_status,refund_completed_at,refund_amount
 ON public.gm_order FOR EACH ROW EXECUTE FUNCTION public.gm_evidence_on_order();
-- Read-only work list. Invoice requests only reach the batch after purchase confirmation.
CREATE OR REPLACE VIEW public.gm_external_evidence_queue AS
WITH totals AS (
 SELECT order_no,sum(amount) AS reversed,bool_or(action='REVIEW') AS review,bool_or(action='VOID') AS voided
 FROM public.gm_external_evidence_adjustment GROUP BY order_no
)
SELECT e.order_no,e.kind,o.payment_method,o.supply_amount,o.vat_amount,
 greatest(0,coalesce(o.actual_payment_amount,0)-coalesce(t.reversed,0)) AS remaining,
 CASE
 WHEN t.review THEN 'REVIEW'
 WHEN t.voided OR (t.reversed>0 AND t.reversed=o.actual_payment_amount) THEN 'CANCELLED'
 WHEN upper(o.customer_status) IN ('CANCEL_REQUESTED','CANCEL_PROCESSING','CANCEL_PARTIAL_REQUESTED','CANCEL_PARTIAL_PROCESSING') THEN 'ON_HOLD'
 WHEN upper(o.customer_status)='CANCEL_COMPLETED' THEN 'WAIT_REFUND'
 WHEN upper(o.customer_status)='CANCEL_PARTIAL_COMPLETED' AND (coalesce(o.refund_amount,0)<>coalesce(t.reversed,0) OR t.reversed IS NULL OR upper(coalesce(o.refund_status,''))<>'COMPLETED') THEN 'WAIT_REFUND'
 WHEN upper(coalesce(o.payment_status,''))<>'PAID' OR coalesce(o.actual_payment_amount,0)<=0 THEN 'WAIT_PAYMENT'
 WHEN e.kind='none' THEN 'CHECK_OBLIGATION'
 WHEN e.kind='invoice' AND coalesce(o.purchase_confirmed_yn,'N')<>'Y' THEN 'WAIT_CONFIRM'
 WHEN t.reversed>0 OR o.supply_amount IS NULL OR o.vat_amount IS NULL OR o.supply_amount+o.vat_amount<>o.actual_payment_amount THEN 'CHECK_TAX_SPLIT'
 WHEN e.kind='invoice' THEN 'INVOICE_BATCH'
 ELSE 'CASH_REQUEST'
 END AS stage,e.issuer,e.created_at,coalesce(t.reversed,0) AS reversed
FROM public.gm_external_evidence e JOIN public.gm_order o USING(order_no)
LEFT JOIN totals t USING(order_no) WHERE e.finalized;
