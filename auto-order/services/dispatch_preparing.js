'use strict';

// Reconcile only a confirmed supplier order. Never move a shipment or claim backwards.
async function markPreparing(db, autoOrderNo = null) {
  const result = await db.query(`
    UPDATE gm_order g SET seller_status='PREPARING', shipping_status='pending', updated_at=now()
    WHERE g.order_no IN (
      SELECT a.order_no FROM gm_auto_order a
      WHERE ($1::text IS NULL OR a.auto_order_no=$1)
        AND a.process_status='COMPLETED' AND a.order_status='ORDERED'
        AND nullif(trim(a.mall_order_no),'') IS NOT NULL
        AND upper(coalesce(nullif(a.cancel_status,''),'NONE')) IN ('NONE','N','NOT_CANCELLED')
    )
    AND upper(trim(g.payment_status)) IN ('PAID','PAYMENT_COMPLETE','PAYMENT_COMPLETED','COMPLETED','COMPLETE','DONE','SUCCESS','SETTLED')
    AND upper(coalesce(g.order_status,'')) IN ('ORDERED','PAID','PAYMENT_COMPLETED')
    AND upper(coalesce(g.seller_status,'')) IN ('','READY_TO_ORDER','ORDERED')
    AND lower(coalesce(g.shipping_status,'')) IN ('','pending')
    AND upper(coalesce(g.customer_status,'')) IN ('','NONE','N')
    AND upper(coalesce(g.cs_status,'')) IN ('','NONE','N')
    AND upper(coalesce(g.cancel_status,'')) IN ('','NONE','N')
    AND upper(coalesce(g.refund_status,'')) IN ('','NONE','N')
    AND coalesce(g.refund_amount,0)=0 AND g.refund_completed_at IS NULL
    AND g.purchase_confirmed_at IS NULL AND coalesce(g.purchase_confirmed_yn,'N')<>'Y'
    AND (to_jsonb(g)->>'shipping_started_at') IS NULL AND (to_jsonb(g)->>'delivered_at') IS NULL
    AND NOT EXISTS (SELECT 1 FROM gm_order_item i WHERE i.order_no=g.order_no
      AND ((to_jsonb(i)->>'shipping_started_at') IS NOT NULL OR nullif(trim((to_jsonb(i)->>'tracking_number')),'') IS NOT NULL OR (to_jsonb(i)->>'shipping_completed_at') IS NOT NULL
        OR upper(coalesce((to_jsonb(i)->>'item_shipping_status'),'')) NOT IN ('','PENDING','PREPARING','READY','NOT_SHIPPED')
        OR upper(coalesce((to_jsonb(i)->>'item_order_status'),'')) ~ 'CANCEL|RETURN|EXCHANGE|DELIVER|SHIPPED|COMPLETE'))
    RETURNING g.order_no`, [autoOrderNo]);
  return result.rows.length;
}
module.exports = markPreparing;
