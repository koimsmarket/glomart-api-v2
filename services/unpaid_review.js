'use strict';
const up=x=>String(x||'').trim().toUpperCase();
function verify(o,items,n,a){
 const q=require('./GM_ORDER_CANCEL_SHIPPING').quote(o,items,o.cs_reason_code);
 if(!items.length||up(o.customer_status)!=='CANCEL_REQUESTED'||up(o.cancel_status)!=='REQUESTED'||
    up(o.cs_status)!=='CANCEL_REQUESTED'||up(o.seller_status)!=='READY_TO_ORDER'||o.cancel_completed_at||
    o.purchase_confirmed_at||up(o.purchase_confirmed_yn)==='Y'||q.manual_shipping_review||q.shipped||
    items.some(i=>i.tracking_number||i.shipping_completed_at||!['','READY_TO_ORDER','PENDING','NOT_ORDERED'].includes(up(i.item_order_status)))||
    up(o.payment_method)!=='BANK_TRANSFER'||Number(o.actual_payment_amount)!==0||
    Number(o.refund_amount||0)||o.refund_completed_at||!['','NONE'].includes(up(o.refund_status))||
    a.reviewed!==true||a.version!==new Date(o.cancel_requested_at).toISOString())
   throw Error('order_review_required');
 const links=new Set([o,...items].map(i=>i.cafe24_order_no).filter(Boolean));
 if(n.source_type==='MIXED'||links.size){
   if(links.size!==1||!links.has(a.cafe)||a.remoteClosed!==true)throw Error('cafe24_review_required');
 }
}
async function checkLedger(c,o,p,a){
 if(p.origin!=='BANK'||p.cash||!p.bank_unverified||p.points!==a.points||p.deposit!==a.deposit)
   throw Error('payment_review_required');
 const key=[o.order_no,o.member_id];
 if((await c.query('SELECT 1 FROM gm_bank_transaction WHERE matched_order_no=$1 AND deposit_amount>0 LIMIT 1',[o.order_no])).rows.length)
   throw Error('bank_review_required');
 const r=(await c.query('SELECT * FROM gm_cancel_refund WHERE order_no=$1 AND member_id=$2 FOR UPDATE',key)).rows[0];
 if(!r&&!p.points&&!p.deposit)return;
 if(!r||r.state!=='REVIEW'||r.origin!=='BANK'||Number(r.cash)!==0||Number(r.points)!==p.points||Number(r.deposit)!==p.deposit)
   throw Error('ledger_review_required');
 // Recreate through the normal settlement path under the same transaction lock.
 await c.query("DELETE FROM gm_cancel_refund WHERE order_no=$1 AND member_id=$2 AND state='REVIEW'",key);
}
module.exports={verify,checkLedger};
