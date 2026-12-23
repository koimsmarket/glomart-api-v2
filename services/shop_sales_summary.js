'use strict';
// Read only. Inputs are trusted per-item snapshots taken at order time plus current order states.
// No payout, customer identifiers or reassignment based on the current customer relationship.
const {sellerShare}=require('../public/builder/GM_COMMISSION_DRAFT');
function stage(row){
 const status=k=>String(row[k]||'').trim().toLowerCase();
 const order=status('order_status'),item=status('item_order_status'),pay=status('payment_status');
 const shipping=status('item_shipping_status')||status('shipping_status');
 if(['cancelled','canceled','returned','refunded'].includes(status('seller_status'))||['complete','cancelled','canceled','done'].includes(status('cancel_status')))return 'excluded';
 if(['cancelled','canceled','returned','refunded'].some(s=>[order,item,pay,shipping].includes(s))||
    status('cancel_status')==='completed'||pay==='failed')return 'excluded';
 if(['request','requested','pending','processing'].includes(status('cancel_status'))||status('customer_status').startsWith('cancel_')||['refund_pending','return_requested','exchange_requested'].includes(item)||item==='exchanged'||status('cs_status')==='processing')return 'held';
 if(status('purchase_confirmed_yn')==='y')return ['paid','overpaid'].includes(pay)?'confirmed':'held';
 if(['shipped','in_transit','delivered','shipping','dispatched','complete','completed'].some(s=>[shipping,status('shipping_status'),status('seller_status')].includes(s)))return 'shipping';
 return 'ordered';
}
function dailySales(rows,seller,day){
 if(typeof seller!=='string'||!seller.trim()||!/^\d{4}-\d\d-\d\d$/.test(day))throw Error('invalid seller or day');
 const result={},seen=new Set();
 for(const key of ['ordered','shipping','confirmed','held','excluded'])result[key]={items:0,sales:0,margin:0,smartfit:0};
 for(const row of rows){
  if(row.seller_id!==seller)continue;
  if(new Date(new Date(row.ordered_at).getTime()+9*3600000).toISOString().slice(0,10)!==day)continue;
  const key=JSON.stringify([row.order_no,row.line_id]);
  if(!row.order_no||row.line_id==null||seen.has(key))throw Error('missing or duplicate order line');
  seen.add(key);
  const state=stage(row),bucket=result[state];
  bucket.items++;
  if(state==='excluded')continue;
  // Self-purchases use the same terms. Only include SmartFit if this seller also earned it.
  const share=sellerShare(row.rates,row.net_paid,row.seller_kind,row.fit_recipient===seller);
  bucket.sales+=row.net_paid;
  if(state==='held')continue;
  bucket.margin+=share.margin;
  bucket.smartfit+=share.smartfit;
 }
 return result;
}
module.exports={dailySales,stage};
