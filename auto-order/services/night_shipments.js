'use strict';
// Reconciliation is a read of an existing supplier purchase, never a checkout.
const mobile=require('./dispatch_mobile');
const clock=/^(?:[01]\d|2[0-3]):[0-5]\d$/;
function windowAt(now,start,end){
 const minutes=s=>Number(s.slice(0,2))*60+Number(s.slice(3));
 const elapsed=(minutes(now)-minutes(start)+1440)%1440;
 return elapsed<(minutes(end)-minutes(start)+1440)%1440;
}
const clear=`upper(coalesce(g.customer_status,'')) IN ('','NONE','N')
 AND upper(coalesce(g.cs_status,'')) IN ('','NONE','N')
 AND upper(coalesce(g.cancel_status,'')) IN ('','NONE','N')
 AND upper(coalesce(g.refund_status,'')) IN ('','NONE','N')
 AND g.purchase_confirmed_at IS NULL AND coalesce(g.purchase_confirmed_yn,'N')<>'Y'
 AND coalesce(g.refund_amount,0)=0 AND g.refund_completed_at IS NULL
 AND coalesce(g.shipping_status,'') NOT ILIKE 'delivered'
 AND g.seller_status IS DISTINCT FROM 'DELIVERED'
 AND (SELECT count(*) FROM gm_order_item i WHERE i.order_no=g.order_no)=1
 AND NOT EXISTS(SELECT FROM gm_order_item i WHERE i.order_no=g.order_no AND (i.shipping_completed_at IS NOT NULL OR upper(i.item_shipping_status)='DELIVERED'
  OR upper(coalesce(i.item_order_status,'')) ~ 'CANCEL|REFUND|RETURN|EXCHANGE'))`;
const linked=`SELECT j.order_no AS "order",j.vendor_no vendor,j.profile_id::text profile,j.cost::int cost,
 i.product_name title,i.quantity::int quantity,i.tracking_number invoice,
 split_part(regexp_replace(i.pi_ii_vi,'^CPKR_',''),'_',3) item
 FROM gm_dispatch_job j JOIN gm_dispatch_result r ON r.job_id=j.id
 JOIN gm_auto_order_work w ON w.work_id=j.work_id AND w.work_status='COMPLETED'
 JOIN gm_auto_order a ON a.auto_order_no=w.auto_order_no AND a.order_no=j.order_no
  AND a.mall_code=j.mall AND a.mall_order_no=j.vendor_no AND a.order_status='ORDERED' AND a.process_status='COMPLETED'
  AND a.cancel_status='NONE' AND a.return_status='NONE' AND a.exchange_status='NONE'
 JOIN gm_dispatch_profile p ON p.id=j.profile_id AND p.enabled AND p.member_id=j.member_id AND p.shop=j.shop AND p.mall=j.mall
 JOIN gm_order g ON g.order_no=j.order_no JOIN gm_order_item i ON i.order_no=g.order_no AND i.mall_code='CPKR'
 WHERE j.member_id=$1 AND j.shop=$2 AND j.state='DONE' AND j.mall='CPKR' AND j.vendor_no IS NOT NULL
 AND ${require('./dispatch_shipment').receiptProof} AND r.payer_shop=j.shop AND g.seller_status IN ('PREPARING','SHIPPING')
 AND ${clear}`;
async function reconcile(ctx){
 const {db,b,g,actor,check}=ctx,scope=[g.member_id,g.shop];
 check(!actor.hq&&actor.browser&&(g.kind==='BUSINESS'||(g.member_id==='derzon'&&g.shop==='AG000001')));
 const rows=async(sql,args)=>(await db.query(sql,args)).rows;
 const [cfg]=await rows(`SELECT to_char(now() AT TIME ZONE 'Asia/Seoul','HH24:MI') tm,
 (SELECT config_value FROM gm_runtime_config WHERE config_key='dispatch_night' AND enabled) setting`);
 const [start,end]=(cfg.setting||'02:00-06:00').split('-');
 check(clock.test(start)&&clock.test(end)&&start!==end);
 const trial=b.test===true;
 if(trial)check(g.shop==='AG000001'&&g.member_id==='derzon');
 if(b.op==='next'&&!trial&&!windowAt(cfg.tm,start,end))return {start,end,outside:true};
 await rows("SELECT pg_advisory_xact_lock(hashtext('night'),hashtext($1))",[g.shop]);
 const query=async()=> {
  const done=await rows(linked,scope);
  const pending=await rows('SELECT q.*,split_part(regexp_replace(oi.pi_ii_vi,\'^CPKR_\',\'\'),\'_\',3) item FROM ('+mobile.pending+') q JOIN gm_order g ON g.order_no=q."order" JOIN gm_order_item oi ON oi.order_no=g.order_no WHERE '+clear,scope);
  return [...done,...pending.map(r=>({...r,cost:r.details.cost}))].filter(t=>!trial||['20261228-A0000004','20261228-A0000002'].includes(t.order));
 };
 if(b.op==='next'){
  const tasks=await query();
  const recent=await rows(`SELECT details->>'order' AS no FROM gm_dispatch_log cl WHERE action='nightClaim'
    AND NOT EXISTS(SELECT FROM gm_dispatch_log done WHERE done.action='nightResult' AND done.details->>'lease'=cl.id::text)
    AND logged_at>now()-interval '4 minutes' AND details->>'shop'=$1
    UNION SELECT details->>'order' FROM gm_dispatch_log WHERE action='nightResult' AND details->>'shop'=$1
    AND logged_at>now()-CASE WHEN details->>'status'='REVIEW' THEN interval '30 minutes' ELSE interval '12 hours' END AND NOT $2::boolean`,[g.shop,trial]);
  const t=tasks.find(t=>!recent.some(r=>r.no===t.order)&&!(b.skip||[]).includes(t.order));
  if(!t)return {start,end,count:tasks.length};
  const [lease]=await rows("INSERT INTO gm_dispatch_log(actor,action,details) VALUES($1,'nightClaim',$2) RETURNING id::text",[g.member_id,JSON.stringify({shop:g.shop,order:t.order,device:actor.browser,trial})]);
  const {order,title,cost,quantity,vendor,invoice}=t;
  return {task:{order,title,cost,quantity,vendor,invoice,lease:lease.id}};
 }
 check(b.op==='result'&&typeof b.lease==='string'&&/^\d{1,19}$/.test(b.lease));
 const [claim]=await rows(`SELECT details FROM gm_dispatch_log WHERE action='nightClaim' AND id=$1 AND actor=$2
 AND logged_at>now()-interval '4 minutes' AND NOT EXISTS(SELECT FROM gm_dispatch_log WHERE action='nightResult' AND details->>'lease'=$3)`,[b.lease,g.member_id,b.lease]);
 check(claim&&claim.details.shop===g.shop&&claim.details.device===actor.browser&&claim.details.trial===trial&&claim.details.order===b.order);
 const result=async status=>{
  await rows("INSERT INTO gm_dispatch_log(actor,action,details) VALUES($1,'nightResult',$2)",[g.member_id,JSON.stringify({shop:g.shop,order:b.order,lease:b.lease,status})]);
  return {status};
 };
 if(b.failure)return result('REVIEW');
 const t=(await query()).find(t=>t.order===b.order);
 if(!t)return result('SKIPPED');
 check(t.cost===b.cost&&b.title===t.title&&t.quantity===b.quantity&&(!t.invoice||t.invoice===b.invoice),'상품 대조 실패',409);
 if(b.stage==='delivered')check(typeof b.delivered==='string'&&b.delivered.slice(0,10).replace(/-/g,'')>=t.order.slice(0,8),'배송일 확인 필요',409);
 if(t.ticket){
  await mobile.mobile({...ctx,action:'mobileReceipt',b:{order:t.order,title:t.title,cost:t.cost,quantity:t.quantity,ticket:t.ticket,vendor:b.vendor,date:b.date}});
 }else check(t.vendor===b.vendor,'주문번호 불일치',409);
 await require('./dispatch_shipment')(db,{vendor:b.vendor,invoice:b.invoice,item:t.item,stage:b.stage,carrier:b.carrier,delivered:b.delivered,arrival:b.arrival},actor.id,t.profile,true);
 return result(b.stage);
}
module.exports={reconcile,windowAt,linked};
