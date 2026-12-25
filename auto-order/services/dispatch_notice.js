'use strict';
const crypto=require('node:crypto');
async function enqueue(db,order,seq){
 const details=JSON.stringify({order,seq:Number(seq),tries:0});
 await db.query("INSERT INTO gm_dispatch_log(actor,action,details) VALUES('AUTO','price_push_pending',$1)",[details]);
}
async function send(order,seq,member){
 const key=process.env.GM_MESSAGE_FCM_BRIDGE_TOKEN?.trim();
 if(!key||!process.env.GM_MESSAGE_FCM_BRIDGE_URL)throw Error('bridge');
 const url=new URL(process.env.GM_MESSAGE_FCM_BRIDGE_URL);
 if(url.protocol!=='https:'||url.pathname!=='/api/life/internal/glomart-notification')throw Error('bridge');
 const id='GP'+crypto.createHash('sha256').update(JSON.stringify(['price-hold',order,seq,member])).digest('hex').slice(0,30);
 const payload={member_id:member,message_no:id,event_type:'ORDER_PRICE_HOLD',request_id:Number(seq),
  title:'주문 취소 요청 안내',body:'가격이 변경되어 주문하신 금액으로 구매가 어렵습니다. 글로마트 마이쇼핑에서 주문 취소를 신청해 주세요.'};
 const r=await fetch(url,{method:'POST',redirect:'error',signal:AbortSignal.timeout(15000),
  headers:{'Content-Type':'application/json',Authorization:'Bearer '+key},body:JSON.stringify(payload)});
 if(!r.ok)throw Error('http_'+r.status);
 const result=await r.json();
 if(!result.ok||!(Number(result.sent)>0))throw Error(result.no_device?'no_device':'not_sent');
 return Number(result.sent);
}
const eligible=` FROM gm_order g JOIN gm_order_message m ON m.order_no=g.order_no
 JOIN gm_auto_order a ON a.order_no=g.order_no JOIN gm_auto_order_work w ON w.auto_order_no=a.auto_order_no
 JOIN gm_dispatch_auto x ON x.work_id=w.work_id
 WHERE g.order_no=$1 AND m.message_type='DIRECT' AND m.opened_at IS NULL
 AND m.direct_message LIKE '행사 종료 등으로 가격이 변경되어 주문하신 금액으로%'
 AND x.held AND x.quote>a.actual_payment_amount AND a.mall_code='CPKR' AND a.cancel_status='NONE'
 AND a.order_status='NOT_ORDERED' AND a.ordered_item_count=0 AND m.sent_at>now()-interval '24 hours'
 AND upper(concat_ws(' ',g.customer_status,g.seller_status,g.order_status,g.payment_status)) !~ 'CANCEL|RETURN|REFUND|EXCHANGE'`;
async function recover(db,order){
 await db.query('SELECT pg_advisory_xact_lock(hashtext($1))',[order]);
 const {rows}=await db.query('SELECT m.message_seq'+eligible+` AND NOT EXISTS(
 SELECT FROM gm_dispatch_log WHERE action IN ('price_push_pending','price_push_sent') AND details->>'order'=$1)`,[order]);
 if(rows.length!==1)return false;
 await enqueue(db,order,rows[0].message_seq);return true;
}
async function drain(pool,deliver=send){
 const {rows}=await pool.query(`WITH pick AS (
 SELECT id FROM gm_dispatch_log WHERE action='price_push_pending'
 AND coalesce((details->>'after')::timestamptz,logged_at)<=now()
 ORDER BY id LIMIT 1 FOR UPDATE SKIP LOCKED)
 UPDATE gm_dispatch_log l SET details=l.details||jsonb_build_object('after',now()+interval '2 minutes','tries',(details->>'tries')::int+1)
 FROM pick WHERE l.id=pick.id RETURNING l.id,l.details`);
 if(!rows.length)return;
 const {id,details:d}=rows[0];
 let status='skipped',sent=0;
 try{
  const {rows:[row]}=await pool.query('SELECT g.member_id'+eligible+' AND m.message_seq=$2',[d.order,d.seq]);
  if(row?.member_id){sent=await deliver(d.order,d.seq,row.member_id);status='sent';}
 }catch(e){
  status=d.tries<3?'pending':'failed';
  console.warn('[price-push]',id,/^(bridge|http_\d+|no_device|not_sent)$/.test(e.message)?e.message:e.code||'transport');
 }
 await pool.query("UPDATE gm_dispatch_log SET action=$2,details=details||$3::jsonb WHERE id=$1 AND details->>'tries'=$4",[id,'price_push_'+status,JSON.stringify({sent}),String(d.tries)]);
 console.info('[price-push]',id,status,sent);
}
function start(pool){
 let busy=false;
 setInterval(async()=>{if(busy)return;busy=true;
  try{await drain(pool);}catch(e){console.error('[price-push] queue',e.code||'error');}finally{busy=false;}
 },15000).unref();
}
module.exports={start,enqueue,drain,send,recover};
