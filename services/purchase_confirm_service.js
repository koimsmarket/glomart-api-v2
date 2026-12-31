'use strict';
const point=require('./member_point_service');
const ledger=require('./bank/gpay_transaction');
const {prepareOrder}=require('./shop_accrual');
const upper=x=>String(x??'').trim().toUpperCase();
const clear=x=>/^(|NONE|N|NULL)$/.test(upper(x));
const gpayBase=()=>String(process.env.GPAY_API_BASE||'https://port-0-guppy-pay-api-mss6kcqn688f1333.sel3.cloudtype.app').trim().replace(/\/+$/,'');
function eligible(o,items){
 if(!o.member_id||!['PAID','OVERPAID'].includes(upper(o.payment_status))||
   upper(o.seller_status)!=='DELIVERED'||!['DELIVERED','COMPLETE','COMPLETED'].includes(upper(o.shipping_status))||
   !['ORDERED','PAID','COMPLETED','DELIVERED'].includes(upper(o.order_status))||
   ![o.customer_status,o.cancel_status,o.cs_status,o.refund_status].every(clear)||
   o.refund_completed_at||o.cancel_completed_at||o.cafe24_order_no||!items.length)return false;
 return items.every(i=>!['GMKR','INTERNAL','CAFE24'].includes(upper(i.source_mall||i.mall_code))&&
  !/CANCEL|RETURN|REFUND|EXCHANGE|FAIL/.test(upper(i.item_order_status))&&
  ['DELIVERED','COMPLETE','COMPLETED'].includes(upper(i.item_shipping_status)));
}
// Timestamp columns are Korea wall time. Do not use the first parcel as the start.
const arrival=`CASE WHEN count(*)>0 AND count(*)=count(shipping_completed_at)
 THEN greatest(max(shipping_completed_at),o.delivered_at) ELSE o.delivered_at END`;
async function remote(o,amount,at){
 const key=String(process.env.GPAY_TRUSTED_CALLER_KEY||'').trim();
 if(key.length<32||!Number.isSafeInteger(amount)||amount<=0)throw Error('gpay_config_or_amount');
 async function post(path,body){
  const r=await fetch(gpayBase()+'/api/gpay/'+path,{method:'POST',redirect:'error',signal:AbortSignal.timeout(9000),
   headers:{'Content-Type':'application/json','x-gpay-trusted-caller':key},body:JSON.stringify(body)});
  if(!r.ok)throw Error('gpay_confirm_rejected');
  const j=await r.json();if(!j.ok)throw Error('gpay_confirm_failed');return j;
 }
 const nonce=await post('security/nonces',{actor_type:'MEMBER',actor_id:o.member_id,action_type:'PURCHASE_CONFIRM',target_ref:'ORDER:'+o.order_no,amount});
 if(!nonce.nonce)throw Error('gpay_nonce_required');
 const r=await post('ledger/purchase-confirm',{order_no:o.order_no,confirmed_at:at,security_actor_type:'MEMBER',security_actor_id:o.member_id,security_nonce:nonce.nonce});
 if(r.order_no!==o.order_no||Number(r.payment_amount_g)!==amount||r.settlement_status!=='CONFIRMED')throw Error('gpay_order_mismatch');
 return {ok:true,idempotent:r.idempotent};
}
async function confirmOne(pool,no,opts={}){
 const c=await pool.connect();
 try{
  await c.query('BEGIN');
  await c.query("SET LOCAL TIME ZONE 'Asia/Seoul'");
  await c.query("SELECT pg_advisory_xact_lock(hashtext($1))",['POINT_PURCHASE_CONFIRM:'+no]);
  const o=(await c.query('SELECT * FROM gm_order WHERE order_no=$1 FOR UPDATE',[no])).rows[0];
  if(!o||opts.member!==undefined&&o.member_id!==opts.member)throw Error('order_not_found');
  if(upper(o.purchase_confirmed_yn)==='Y'||o.purchase_confirmed_at||upper(o.customer_status)==='PURCHASE_CONFIRMED'){
   await c.query('COMMIT');return {ok:true,idempotent:true,order_no:no};
  }
  const items=(await c.query('SELECT * FROM gm_order_item WHERE order_no=$1 ORDER BY pi_ii_vi FOR UPDATE',[no])).rows;
  if(!eligible(o,items))throw Error('action_not_allowed_for_current_status');
  if(opts.automatic){
   const cfg=await require('./purchase_schedule').read(c,true);
   if(!cfg.auto||!(await c.query(`SELECT (SELECT ${arrival} FROM gm_order_item WHERE order_no=o.order_no)
    +$2::int*interval '1 day'<=localtimestamp AS due FROM gm_order o WHERE o.order_no=$1`,[no,cfg.days])).rows[0]?.due)throw Error('not_due');
  }
  const gpay=upper(o.payment_method)==='GPAY';
  let reward={skipped:true},payment={skipped:true},amount;
  if(gpay){
   const saga=(await c.query("SELECT * FROM gm_purchase_saga WHERE order_no=$1 FOR UPDATE",[no])).rows[0];
   if(!saga||saga.member_id!==o.member_id||!['ORDER_PAID','DELIVERED'].includes(saga.status))throw Error('gpay_payment_review');
   amount=Number(saga.gpay_amount);
   if(upper(o.point_reward_status)!=='PENDING'||o.point_reward_pending_amount==null||!Number.isSafeInteger(Number(o.point_reward_pending_amount))||Number(o.point_reward_pending_amount)<0)throw Error('reward_review');
   reward=await point.confirmPurchaseReward(pool,no,c);
   await ledger.rewardRecorded(pool,no,no,c);
  }else await c.query("UPDATE gm_order SET customer_status='PURCHASE_CONFIRMED',purchase_confirmed_yn='Y',purchase_confirmed_at=localtimestamp,updated_at=now() WHERE order_no=$1",[no]);
  // Commission terms are immutable snapshots. Missing terms must never be guessed.
  const lines=await prepareOrder(c,no,new Map());
  if(gpay)payment=await remote(o,amount,(await c.query("SELECT now() AS at")).rows[0].at);
  await c.query('COMMIT');
  return {ok:true,order_no:no,reward,gpay:payment,lines};
 }catch(e){await c.query('ROLLBACK').catch(()=>{});throw e;}finally{c.release();}
}
module.exports={gpayBase,confirmOne,eligible,arrival};
