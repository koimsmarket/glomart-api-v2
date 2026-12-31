'use strict';
const {createHash}=require('node:crypto');

// Tokens describe the rendered page, including shipment joins and partial claim rows.
// A timestamp on gm_order alone misses changes to items and time-dependent actions.
function listRow(o){
  const {source_type,cafe24_order_no,order_no,ordered_at,display_status,actions,
    total_payment_price,total_product_price,total_delivery_fee,extra_area_delivery_fee,
    order_status,customer_status,payment_status,shipping_status,cs_status,refund_status,
    purchase_confirmed_yn,items}=o;
  return {source_type,cafe24_order_no,order_no,ordered_at,display_status,actions,
    total_payment_price,total_product_price,total_delivery_fee,extra_area_delivery_fee,
    order_status,customer_status,payment_status,shipping_status,cs_status,refund_status,
    purchase_confirmed_yn,cancellation:{blocked:!!o.cancellation?.blocked},items};
}

module.exports=function delta(page,known){
  const have=new Set(typeof known==='string'&&known.length<=2200
    ?known.split('.').filter(s=>/^[A-Za-z0-9_-]{43}$/.test(s)):[]);
  const orders=[],tokens=[];
  for(const order of page.orders){
    const row=listRow(order);
    const token=createHash('sha256').update(JSON.stringify(row)).digest('base64url');
    tokens.push(token);
    if(!have.has(token))orders.push({...row,token});
  }
  // The ordered manifest is authoritative even for an empty page or a tab change.
  return {...page,sync:1,tokens,orders};
};
