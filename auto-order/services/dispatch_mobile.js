'use strict';
const pending=`
 SELECT a.order_no AS "order",w.work_id::text AS work,p.id::text AS profile,
 i.product_name AS title,i.option_value AS option,i.quantity::integer AS quantity,
 l.id::text AS ticket,l.details,l.logged_at,j.id::text AS job
 FROM gm_auto_order_work w JOIN gm_auto_order a USING(auto_order_no)
 JOIN gm_dispatch_assignment d ON d.work_id=w.work_id
 JOIN gm_dispatch_payment m ON m.shop=d.shop AND m.preferred='MONEY'
 JOIN gm_dispatch_profile p ON p.id=m.money_profile AND p.enabled AND p.mall='CPKR'
 AND p.shop=d.shop AND p.member_id=d.member_id
 JOIN gm_auto_order_item i ON i.auto_order_no=a.auto_order_no
 LEFT JOIN gm_dispatch_job j ON j.work_id=w.work_id AND j.state IN ('CHECKING','VERIFY')
 JOIN LATERAL (SELECT id,details,logged_at FROM gm_dispatch_log
   WHERE action='bindCheckout' AND actor=d.member_id AND
    ((j.id IS NOT NULL AND details->>'job'=j.id::text)
     OR (j.id IS NULL AND details->>'secondary'='true' AND details->>'work'=w.work_id::text))
   ORDER BY id DESC LIMIT 1) l ON true
 WHERE d.member_id=$1 AND d.shop=$2 AND a.mall_code='CPKR'
 AND w.work_status='RUNNING' AND w.work_type='ORDER' AND a.process_status='RUNNING'
 AND a.order_status='NOT_ORDERED' AND a.cancel_status='NONE' AND a.return_status='NONE' AND a.exchange_status='NONE'
 AND a.received_item_count=1 AND a.ordered_item_count=0 AND nullif(a.mall_order_no,'') IS NULL
 AND (j.id IS NULL OR (j.profile_id=p.id AND j.member_id=d.member_id AND j.shop=d.shop))
 AND l.details->>'preferred'='MONEY'
 AND (j.id IS NOT NULL OR (l.details->>'profile'=p.id::text AND l.details->>'revision'=d.assigned_at::text))
 ORDER BY l.id DESC LIMIT 100`;
const norm=s=>String(s||'').normalize('NFC').replace(/\s/g,'').toLowerCase();
function matches(r,b){
 return !!r && r.order===b.order && r.ticket===b.ticket && r.details.cost===b.cost &&
  Number.isSafeInteger(b.cost)&&b.cost>0&&r.quantity===b.quantity&&r.quantity===1&&
  typeof b.title==='string'&&b.title.length<=500&&norm(r.title).length>=5&&norm(r.title)===norm(b.title);
}
function settled(rows,cost){
 return rows.length===1&&rows[0].kind==='PAY'&&Number(rows[0].delta)===-cost&&rows[0].valid===true;
}
function ledgerIssue(rows,cost){
 if(!rows.length)return '쿠팡 주문번호에 연결된 쿠페이 내역 없음 · 사용내역 동기화 필요';
 if(rows.some(r=>r.kind!=='PAY'))return '취소·환불 등 결제 외 거래 확인 필요';
 if(rows.length!==1)return '동일 쿠팡 주문번호에 결제 기록이 여러 건입니다';
 if(Number(rows[0].delta)!==-cost)return '쿠페이 결제금액 불일치';
 if(rows[0].profile_ok===false)return '쿠페이 구매 프로필 불일치';
 if(rows[0].date_ok===false)return '쿠팡 주문일과 쿠페이 거래일 불일치';
 return '주문서 생성 후 24시간 내 거래인지 확인 필요';
}
async function mobile({db,g,b,action,check,conflict,run,actor}){
 const scope=[g.member_id,g.shop];
 check(!actor.hq&&(g.kind==='BUSINESS'||(g.member_id==='derzon'&&g.shop==='AG000001')));
 const query=async(sql,args)=>(await db.query(sql,args)).rows;
 if(action==='mobilePending'){
  const list=await query(pending,scope);
  return {tasks:list.map(({order,title,option,quantity,ticket,details})=>({order,title,option,quantity,ticket,cost:details.cost}))};
 }
 check(typeof b.vendor==='string'&&/^[1-9]\d{8,24}$/.test(b.vendor)&&typeof b.order==='string'&&/^\d{8}-A\d{7}$/.test(b.order)
  &&typeof b.ticket==='string'&&/^[1-9]\d{0,18}$/.test(b.ticket),'주문 식별값 오류',400);
 await query("SELECT pg_advisory_xact_lock(hashtext('gm-mobile'),hashtext($1))",[b.order]);
 const done=await query("SELECT vendor_no,cost FROM gm_dispatch_job WHERE member_id=$1 AND shop=$2 AND order_no=$3 AND mall='CPKR' AND state='DONE'",[...scope,b.order]);
 if(done.length){
  conflict(done.length===1&&done[0].vendor_no===b.vendor&&Number(done[0].cost)===b.cost);
  return {order:b.order,vendor:b.vendor,already:true};
 }
 const open=await query(pending,scope);
 const candidates=open.filter(x=>x.order===b.order);
 conflict(open.length<100&&open.filter(x=>x.details.cost===b.cost&&norm(x.title)===norm(b.title)).length===1);
 const r=candidates[0];
 conflict(candidates.length===1&&matches(r,b));
 const [p]=await query("SELECT id,login,browser_hash FROM gm_dispatch_profile WHERE member_id=$1 AND shop=$2 AND id=$3 AND enabled AND mall='CPKR' FOR UPDATE",[...scope,r.profile]);
 conflict(p?.browser_hash);
 const d=r.details;
 const tx=await query(`SELECT t.kind,t.delta,(t.profile_id=$3 AND t.occurred>=date_trunc('minute',$6::timestamptz AT TIME ZONE 'Asia/Seoul')
   AND t.occurred<=now() AT TIME ZONE 'Asia/Seoul' AND t.occurred<($6::timestamptz AT TIME ZONE 'Asia/Seoul')+interval '24 hours'
   AND to_char(t.occurred,'YYYY-MM-DD')=$7) AS valid, t.profile_id=$3 AS profile_ok, to_char(t.occurred,'YYYY-MM-DD')=$7 AS date_ok
   FROM gm_dispatch_tx t JOIN gm_dispatch_wallet v ON v.id=t.wallet
   WHERE v.member_id=$1 AND v.shop=$2 AND v.login=$4 AND t.vendor=$5 AND t.method='MONEY'`,
   [...scope,r.profile,p.login.trim().toLowerCase(),b.vendor,r.logged_at,b.date]);
 if(!settled(tx,b.cost))check(false,ledgerIssue(tx,b.cost)+' · 재결제 금지',409);
 const payload={order:r.order,cost:d.cost,checkout:d.checkout,profile:r.profile,login:p.login,
  vendor:b.vendor,receiptArrival:b.arrival,job:r.job,secondary:d.secondary===true,work:r.work,revision:d.revision};
 const result=await run(db,actor,'receipt',payload,r.profile);
 await query('INSERT INTO gm_dispatch_log(actor,action,details) VALUES($1,$2,$3)',[actor.id,'mobileReceipt',JSON.stringify({order:r.order,vendor:b.vendor,ticket:r.ticket,profile:r.profile,shop:g.shop,cost:d.cost})]);
 return result;
}
module.exports={pending,mobile,matches,settled,ledgerIssue};
