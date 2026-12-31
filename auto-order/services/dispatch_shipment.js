'use strict';
// Called inside the dispatch transaction. Never infer completion from a timeline label.
module.exports=async function shipment(db,b,actor,profile,night=false){
 const ensure=(ok,msg='배송 정보가 주문과 일치하지 않거나 처리할 수 없는 상태입니다.')=>{
  if(!ok)throw Object.assign(Error(msg),{status:409});
 };
 const {vendor,invoice,item,stage,arrival}=b;
 const carrier=night?b.carrier:'로켓배송';
 const delivered=night&&stage==='delivered'?b.delivered:null;
 ensure(!night||['한진택배','로켓배송','CJ대한통운','롯데택배','우체국택배','로젠택배','쿠팡로지스틱스서비스'].includes(carrier));
 if(night&&stage==='delivered'){
  ensure(typeof delivered==='string'&&/^20\d\d-\d\d-\d\d (?:[01]\d|2[0-3]):[0-5]\d$/.test(delivered));
  const stamp=Date.parse(delivered.replace(' ','T')+':00+09:00');
  ensure(stamp<=Date.now()+60000&&new Date(stamp+32400000).toISOString().slice(0,16).replace('T',' ')===delivered);
 }
 const ranks=['pending','preparing','shipped','in_transit','delivered'];
 ensure([vendor,invoice,item].every(v=>typeof v==='string'&&/^[1-9]\d{6,24}$/.test(v))&&ranks.indexOf(stage)>=2);
 ensure(!arrival||(/^\d{4}-\d\d-\d\d$/.test(arrival)&&Number.isFinite(Date.parse(arrival))&&new Date(arrival).toISOString().slice(0,10)===arrival));
 const rows=async(q,p)=>(await db.query(q,p)).rows;
 const found=await rows(`SELECT j.id::text job,j.order_no,j.profile_id,j.member_id,g.seller_status,g.shipping_status,
  i.item_shipping_status,i.tracking_number,i.carrier_name,i.shipping_completed_at
 FROM gm_dispatch_job j JOIN gm_dispatch_result r ON r.job_id=j.id
 JOIN gm_auto_order_work w ON w.work_id=j.work_id
 JOIN gm_auto_order a ON a.auto_order_no=w.auto_order_no AND a.order_no=j.order_no
 JOIN gm_order g ON g.order_no=j.order_no
 JOIN gm_order_item i ON i.order_no=g.order_no AND i.mall_code='CPKR'
 JOIN gm_auto_order_item ai ON ai.auto_order_no=a.auto_order_no AND regexp_replace(ai.pi_ii_vi,'^CPKR_','')=regexp_replace(i.pi_ii_vi,'^CPKR_','')
 WHERE j.state='DONE' AND j.mall='CPKR' AND j.vendor_no=$1 AND a.mall_order_no=$1 AND a.mall_code=j.mall
 AND ${night?module.exports.receiptProof:'r.confirmed_at IS NOT NULL'} AND r.payer_shop=j.shop AND w.work_status='COMPLETED'
 AND a.order_status='ORDERED' AND a.process_status='COMPLETED' AND a.received_item_count=1
 AND a.cancel_status='NONE' AND a.return_status='NONE' AND a.exchange_status='NONE'
 AND (SELECT count(*) FROM gm_order_item WHERE order_no=g.order_no)=1
 AND split_part(regexp_replace(ai.pi_ii_vi,'^CPKR_',''),'_',3)=$2 AND ai.quantity=i.quantity AND ai.mall_order_no=$1
 AND upper(coalesce(g.customer_status,'')) IN ('','NONE','N')
 AND upper(coalesce(g.cs_status,'')) IN ('','NONE','N')
 AND upper(coalesce(g.cancel_status,'')) IN ('','NONE','N')
 AND upper(coalesce(g.refund_status,'')) IN ('','NONE','N')
 AND upper(g.payment_status) IN ('PAID','PAYMENT_COMPLETE','PAYMENT_COMPLETED','COMPLETED','COMPLETE','DONE','SUCCESS','SETTLED')
 AND upper(g.order_status) IN ('ORDERED','PAID','PAYMENT_COMPLETED')
 AND upper(coalesce(i.item_order_status,'')) !~ 'CANCEL|REFUND|RETURN|EXCHANGE'
 AND coalesce(g.refund_amount,0)=0 AND g.refund_completed_at IS NULL
 AND g.purchase_confirmed_at IS NULL AND coalesce(g.purchase_confirmed_yn,'N')<>'Y'
 FOR UPDATE OF g,i,j,a,ai`,[vendor,item]);
 const o=found[0];
 ensure(found.length===1&&(profile==null?o.order_no===b.order:String(o.profile_id)===String(profile)&&o.member_id===actor));
 ensure(['PREPARING','SHIPPING','DELIVERED'].includes(o.seller_status));
 ensure(!o.tracking_number||o.tracking_number===invoice,'기존 송장과 다릅니다. 본사 확인이 필요합니다.');
 ensure(!o.carrier_name||o.carrier_name===carrier);
 if(night)ensure(!o.shipping_completed_at&&o.seller_status!=='DELIVERED'&&String(o.shipping_status).toLowerCase()!=='delivered'&&String(o.item_shipping_status).toLowerCase()!=='delivered');
 const completed=stage==='delivered';
 ensure(completed||(!o.shipping_completed_at&&o.seller_status!=='DELIVERED'));
 for(const val of [o.shipping_status,o.item_shipping_status]){
  const rank=ranks.indexOf(String(val||'pending').toLowerCase());
  ensure(rank>=0&&rank<=ranks.indexOf(stage),'기존 배송 단계를 되돌릴 수 없습니다.');
 }
 const prior=(await rows("SELECT details FROM gm_dispatch_log WHERE action='shipment' AND details->>'job'=$1 ORDER BY id DESC LIMIT 1",[o.job]))[0]?.details;
 const eta=arrival||prior?.arrival||null;
 if(prior?.stage===stage&&prior.invoice===invoice&&prior.arrival===eta&&o.tracking_number===invoice&&o.shipping_status===stage&&o.item_shipping_status===stage)return {stage,unchanged:true};
 await db.query(`UPDATE gm_order_item SET carrier_name=$5,tracking_number=$2,item_shipping_status=$3,
 shipping_started_at=coalesce(shipping_started_at,CASE WHEN $6::timestamp IS NULL THEN now() AT TIME ZONE 'Asia/Seoul' END),shipping_completed_at=CASE WHEN $4 THEN coalesce(shipping_completed_at,$6::timestamp,now()) ELSE shipping_completed_at END,updated_at=now() WHERE order_no=$1`,[o.order_no,invoice,stage,completed,carrier,delivered]);
 await db.query('UPDATE gm_order SET seller_status=$2,shipping_status=$3,updated_at=now() WHERE order_no=$1',[o.order_no,completed?'DELIVERED':'SHIPPING',stage]);
 await db.query("INSERT INTO gm_dispatch_log(actor,action,details) VALUES($1,'shipment',$2)",[actor,JSON.stringify({job:o.job,order:o.order_no,vendor,item,invoice,stage,arrival:eta,carrier,delivered,source:night?'night':profile==null?'hq':'runner'})]);
 return {stage,arrival:eta};
};
// A server-verified mobile payment can prove the shipment link independently
// of HQ settlement approval. Never change approval or purchase confirmation.
module.exports.receiptProof=`(r.confirmed_at IS NOT NULL OR EXISTS (
 SELECT 1 FROM gm_dispatch_log proof WHERE proof.action='mobileReceipt'
 AND proof.actor=j.member_id AND proof.details->>'shop'=j.shop
 AND proof.details->>'profile'=j.profile_id::text
 AND proof.details->>'order'=j.order_no AND proof.details->>'vendor'=j.vendor_no
 AND proof.details->>'cost'=j.cost::int::text AND proof.details->>'ticket' IS NOT NULL
))`;
