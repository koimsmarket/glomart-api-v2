'use strict';
const bank=require('./GM_ORDER_REFUND_BANK'),deposit=require('./GM_ORDER_REFUND_DEPOSIT');
const one=async(c,q,p)=>(await c.query(q,p)).rows[0];
const up=x=>String(x||'').toUpperCase();
function money(v){
 const n=Number(v??0);
 if(!Number.isSafeInteger(n)||n<0)throw Error('refund_amount_invalid');
 return n;
}
async function deposits(c,no,lock=false){
 return (await c.query("SELECT bank_transaction_id,matched_amount FROM gm_bank_transaction WHERE matched_order_no=$1 AND process_status IN ('MATCHED','MANUAL') AND source_type='FILE' AND matched_amount=deposit_amount AND deposit_amount>0 AND COALESCE(withdraw_amount,0)=0 ORDER BY bank_transaction_id"+(lock?' FOR UPDATE':''),[no])).rows;
}
const deposited=rows=>money(rows.reduce((a,x)=>a+money(x.matched_amount),0));
async function split(c,o){
 const key=[o.order_no,o.member_id];
 const used=await one(c,"SELECT (SELECT sum(use_amount) FROM gm_point_transaction WHERE order_no=$1 AND member_id=$2 AND transaction_type='ORDER_USE') points,(SELECT sum(withdraw_amount) FROM gm_deposit_transaction WHERE order_no=$1 AND member_id=$2 AND transaction_type='ORDER_USE') deposit",key);
 const points=money(used.points),dep=money(used.deposit);
 if(money(o.point_used_amount)&&money(o.point_used_amount)!==points)throw Error('point_use_mismatch');
 const paid=money(o.actual_payment_amount);
 const saga=await one(c,"SELECT gpay_amount,point_used_krw,member_id,status FROM gm_purchase_saga WHERE order_no=$1 AND gpay_payment_ref IS NOT NULL",[o.order_no]);
 const isG=!!saga||up(o.payment_method).replace(/[-_ ]/g,'')==='GPAY';
 let cash=paid;
 if(saga){
  if(saga.member_id!==o.member_id||saga.status!=='ORDER_PAID'||money(saga.point_used_krw)!==points||(paid&&paid!==money(saga.gpay_amount)))throw Error('gpay_payment_mismatch');
  cash=money(saga.gpay_amount);
 }
 const total=money(o.total_payment_price||o.expected_payment_amount);
 if(!isG){
  // A submitted amount or PAID label is not a bank receipt.
  const received=deposited(await deposits(c,o.order_no));
  if(!received)return {origin:'BANK',cash:0,points,deposit:dep,bank_unverified:true};
  if(received!==paid)throw Error('bank_reconciliation_required');
  return {origin:'BANK',cash:received,points,deposit:dep};
 }
 if(!cash&&['PAID','OVERPAID','PAYMENT_COMPLETE','PAYMENT_COMPLETED','COMPLETED','COMPLETE','DONE','SUCCESS','SETTLED'].includes(up(o.payment_status)))cash=money(total-points-dep);
 if(isG&&cash&&total&&cash+points+dep!==total)throw Error('gpay_payment_mismatch');
 return {origin:isG?'GPAY':'BANK',cash,points,deposit:dep};
}
function destination(plan,choice){
 if(!plan.cash)return 'NONE';
 if(plan.origin==='GPAY'){
  if(choice&&choice!=='GPAY')throw Error('gpay_refund_required');
  return 'GPAY';
 }
 if(!['BANK','GPAY'].includes(choice))throw Error('refund_method_required');
 return choice;
}
async function restorePoints(c,o,amount){
 if(!amount)return;
 const k=[o.order_no,o.member_id];
 await c.query("SELECT pg_advisory_xact_lock(hashtext($1))",['POINT_ORDER_USE:'+o.order_no]);
 if(await one(c,"SELECT 1 FROM gm_point_transaction WHERE order_no=$1 AND member_id=$2 AND transaction_type='ORDER_REFUND'",k))throw Error('point_refund_duplicate');
 const m=await one(c,'SELECT member_id FROM gm_member WHERE member_id=$1 FOR UPDATE',[o.member_id]);
 if(!m)throw Error('member_not_found');
 const b=await one(c,'UPDATE gm_point_balance SET balance_amount=balance_amount+$2,updated_at=now() WHERE member_id=$1 RETURNING balance_amount',[o.member_id,amount]);
 if(!b)throw Error('point_balance_not_found');
 await c.query("INSERT INTO gm_point_transaction(order_no,member_id,transaction_at,transaction_type,grant_amount,use_amount,balance_after,description,created_at) VALUES ($1,$2,now(),'ORDER_REFUND',$3,0,$4,'주문 취소 사용 적립금 복원',now())",[...k,amount,b.balance_amount]);
 await c.query('UPDATE gm_member SET point_balance=$2,updated_at=now() WHERE member_id=$1',[o.member_id,b.balance_amount]);
}
async function apply(c,o,plan,method,review){
 if(!plan)return null;
 if([o.customer_status,o.cs_status,o.seller_status].some(x=>/^RETURN(?!_WITHDRAWN|_REJECTED)/.test(up(x)))){
  if(![o.customer_status,o.cs_status,o.seller_status].some(x=>up(x)==='RETURN_COMPLETED'))throw Error('return_confirmation_required');
  const confirmed=await c.query("SELECT return_received_at,return_confirm_yn FROM gm_cs WHERE order_no=$1 AND lower(cs_type) LIKE 'return%' FOR UPDATE",[o.order_no]);
  if(!confirmed.rows.length||confirmed.rows.some(x=>!x.return_received_at||x.return_confirm_yn!=='Y'))throw Error('return_confirmation_required');
 }
 const {cash,points,deposit:dep,origin}=plan;
 if(!(cash||points||dep))return null;
 if(method!==destination(plan,method))throw Error('refund_method_invalid');
 if(!['','NONE'].includes(up(o.refund_status))||o.refund_completed_at||money(o.refund_amount))throw Error('refund_already_recorded');
 if(['COMPLETED','GRANTED','PAID'].includes(up(o.point_reward_status)))throw Error('reward_review_required');
 const state=review?'REVIEW':!cash?'DONE':method==='BANK'?'BANK_PENDING':'QUEUED';
 const k=[o.order_no,o.member_id];
 await c.query('INSERT INTO gm_cancel_refund(order_no,member_id,origin,method,cash,points,deposit,state) VALUES($1,$2,$3,$4,$5,$6,$7,$8)',[...k,origin,method,cash,points,dep,state]);
 const out={...plan,method,status:state,amount:cash};
 if(review){
  if(method==='BANK')await bank.memberRefundAccount(c,o.member_id);
  return out;
 }
 if(origin==='BANK'&&cash){
  const proof=await deposits(c,o.order_no,true);
  if(deposited(proof)!==cash)throw Error('bank_reconciliation_required');
  for(const x of proof)await c.query('INSERT INTO gm_cancel_bank_proof(bank_transaction_id,order_no) VALUES($1,$2)',[x.bank_transaction_id,o.order_no]);
 }
 await restorePoints(c,o,points);
 if(dep)await deposit.apply(c,{order_no:o.order_no,member_id:o.member_id,amount:dep});
 if(method==='BANK')await bank.prepare(c,{order_no:o.order_no,member_id:o.member_id,amount:cash});
 else if(method==='GPAY')await c.query("UPDATE gm_order SET refund_method='GPAY',refund_status='PENDING',refund_amount=$3,refund_completed_at=NULL,updated_at=now() WHERE order_no=$1 AND member_id=$2",[...k,cash]);
 else if(!dep)await c.query("UPDATE gm_order SET refund_method='POINT',refund_status='COMPLETED',refund_amount=0,refund_completed_at=now() WHERE order_no=$1 AND member_id=$2",k);
 await c.query("UPDATE gm_order SET point_reward_pending_amount=0,point_reward_status='CANCELLED' WHERE order_no=$1 AND point_reward_status='PENDING'",[o.order_no]);
 return out;
}
async function credit(p){
 const base=new URL(process.env.GPAY_API_BASE_URL||process.env.GPAY_SERVER_URL||"https://port-0-guppy-pay-api-mss6kcqn688f1333.sel3.cloudtype.app"),secret=String(process.env.GPAY_TRUSTED_CALLER_KEY||'').trim();
 if(base.protocol!=='https:'||secret.length<32)throw Error('refund_bridge_missing');
 const path=p.origin==='BANK'?'bank-refund':'refund';
 const headers={'content-type':'application/json','x-gpay-trusted-caller':secret};
 if(p.origin==='BANK'){
  const token=String(process.env.GPAY_GLOMART_BANK_TOKEN||'').trim();
  if(token.length<32)throw Error('bank_bridge_missing');
  headers['x-gpay-bank-proof']=require('crypto').createHmac('sha256',token).update(JSON.stringify(['cancel-v1',p.order_no,p.member_id,money(p.cash)])).digest('hex');
 }
 const r=await fetch(new URL('/api/gpay/ledger/payment/'+path,base),{method:'POST',redirect:'error',signal:AbortSignal.timeout(8000),headers,
 body:JSON.stringify({order_no:p.order_no,member_id:p.member_id,refund_amount_g:money(p.cash),idempotency_key:'cancel-v1:'+p.order_no})});
 if(!r.ok)throw Error('refund_remote_pending');
 return r.json();
}
// Only committed cancellations are deliverable. Never send money based on a checkout total.
async function deliver(pool,send=credit){
 const c=await pool.connect();
 try{
  await c.query('BEGIN');
  const p=await one(c,"SELECT f.* FROM gm_cancel_refund f JOIN gm_order o USING(order_no,member_id) WHERE f.state='QUEUED' AND f.method='GPAY' AND f.retry_at<=now() AND o.customer_status='CANCEL_COMPLETED' AND o.refund_method='GPAY' AND o.refund_status='PENDING' AND o.refund_amount=f.cash ORDER BY f.retry_at LIMIT 1 FOR UPDATE OF f,o SKIP LOCKED");
  if(!p){await c.query('COMMIT');return false;}
  const k=[p.order_no,p.member_id];
  let verified=true;
  if(p.origin==='BANK'){
   const proof=await deposits(c,p.order_no,true);
   const reserved=(await c.query('SELECT bank_transaction_id FROM gm_cancel_bank_proof WHERE order_no=$1',[p.order_no])).rows;
   verified=deposited(proof)===money(p.cash)&&proof.length===reserved.length&&proof.every(x=>reserved.some(r=>String(r.bank_transaction_id)===String(x.bank_transaction_id)));
  }
  let r;
  if(verified)try{r=await send(p);}catch{r=null;}
  if(r?.ok===true&&r.request_id&&r.member_id===p.member_id&&r.order_no===p.order_no&&Number(r.refund_amount_g)===money(p.cash)){
   await c.query("UPDATE gm_cancel_refund SET state='DONE',request_ref=$3,updated_at=now() WHERE order_no=$1 AND member_id=$2",[...k,String(r.request_id)]);
   await c.query("UPDATE gm_order SET refund_status='COMPLETED',refund_completed_at=now(),updated_at=now() WHERE order_no=$1 AND member_id=$2",k);
  }else await c.query("UPDATE gm_cancel_refund SET attempts=attempts+1,retry_at=now()+interval '30 seconds'*least(attempts+1,60),updated_at=now() WHERE order_no=$1 AND member_id=$2",k);
  await c.query('COMMIT');
  return true;
 }catch(e){await c.query('ROLLBACK');throw e;}finally{c.release();}
}
async function start(pool){
 await pool.query(require('fs').readFileSync(require('path').join(__dirname,'../migrations/166_order_refund.sql'),'utf8'));
 console.log('[refund] ready');
 let busy=false;
 const tick=async()=>{if(busy)return;busy=true;try{await deliver(pool);}catch(e){console.error('[refund] pending',e.code);}finally{busy=false;}};
 setInterval(tick,15000).unref();
 tick();
}
module.exports={split,destination,apply,deliver,start};
