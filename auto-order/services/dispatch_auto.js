'use strict';
const DEFAULT='AG000001';
const manual=()=>require('./manual_dispatch');
const get=async(db,sql,args=[])=>(await db.query(sql,args)).rows[0];
async function policy(db,actor,b){
 const {check}=manual();
 check(actor.hq);
 if(b.save){
  const {enabled,minutes,margin_bp,parents,revision}=b;
  const code=s=>/^AG[0-9]{6,16}$/.test(s);
  check(typeof enabled==='boolean'&&Number.isInteger(minutes)&&minutes>=1&&minutes<=1440&&Number.isInteger(margin_bp)&&margin_bp>=0&&margin_bp<10000&&parents&&typeof parents==='object'&&!Array.isArray(parents)&&Object.entries(parents).every(([k,v])=>code(k)&&typeof v==='string'&&code(v)&&k!==v&&!parents[v]),'인계 시간, 마진과 상위 등록샵 연결을 확인하세요.',400);
  const changed=await get(db,'UPDATE gm_dispatch_policy SET enabled=$1,minutes=$2,margin_bp=$3,parents=$4,revision=revision+1 WHERE revision=$5 RETURNING *',[enabled,minutes,margin_bp,JSON.stringify(parents),revision]);
  check(changed,'설정이 변경되었습니다. 다시 조회하세요.',409);
  await db.query("INSERT INTO gm_dispatch_log(actor,action,details) VALUES($1,'policy',$2)",[actor.id,JSON.stringify(changed)]);
 }
 return {policy:await get(db,'SELECT * FROM gm_dispatch_policy'),alerts:(await db.query(`
  SELECT j.order_no,j.member_id,j.state,x.note,x.quote FROM gm_dispatch_auto x JOIN gm_dispatch_job j ON j.id=x.job_id
  WHERE j.state IN ('CHECKING','VERIFY') ORDER BY j.id DESC LIMIT 100`)).rows,
  failed:(await get(db,'SELECT count(*) n FROM gm_dispatch_inbox WHERE NOT synced AND attempts>=5')).n};
}
async function hold(db,work){
 await db.query(`INSERT INTO gm_dispatch_auto(work_id,held) VALUES($1,true) ON CONFLICT(work_id) DO UPDATE SET held=true`,[work]);
}
async function route(db,mall){
 const cfg=await get(db,'SELECT * FROM gm_dispatch_policy WHERE enabled FOR SHARE');
 if(!cfg)return;
 const pending=await get(db,`SELECT 1 FROM gm_dispatch_inbox i JOIN gm_auto_order a USING(order_no)
  JOIN gm_auto_order_work w USING(auto_order_no) LEFT JOIN gm_dispatch_auto x ON x.work_id=w.work_id
  WHERE i.synced AND a.mall_code=$1 AND w.work_type='ORDER' AND w.work_status='READY' AND NOT coalesce(x.held,false) LIMIT 1`,[mall]);
 if(!pending)return;
 const people=(await db.query(`SELECT g.*,bool_or(p.seen>now()-interval '90 seconds' AND p.grant_version=g.changed_at) online,
 bool_or(p.seen>now()-interval '90 seconds' AND p.grant_version=g.changed_at AND j.id IS NULL) free
 FROM gm_dispatch_grant g LEFT JOIN gm_dispatch_profile r ON r.member_id=g.member_id AND r.shop=g.shop AND r.enabled AND r.mall=$1
 LEFT JOIN gm_dispatch_presence p ON p.profile_id=r.id
 LEFT JOIN gm_dispatch_job j ON j.profile_id=r.id AND j.state IN ('CHECKING','VERIFY')
 WHERE g.enabled GROUP BY g.member_id ORDER BY g.member_id`,[mall])).rows;
 const valid=[];
 for(const person of people){
  try{await manual().grant(db,person.member_id);valid.push(person);}
  catch(e){if(e.status!==403)throw e;}
 }
 const list=(await db.query(manual().available+`
  AND EXISTS(SELECT FROM gm_dispatch_inbox i WHERE i.order_no=g.order_no AND synced)
  AND NOT EXISTS(SELECT FROM gm_dispatch_auto x WHERE x.work_id=w.work_id AND (x.held OR x.job_id IS NOT NULL))
  AND (d.member_id IS NULL OR EXISTS(SELECT FROM gm_dispatch_auto x WHERE x.work_id=w.work_id AND x.owner_id=d.member_id))
  ORDER BY w.priority DESC,w.requested_at,w.work_id FOR UPDATE OF w,g,a SKIP LOCKED`,[mall])).rows;
 for(const w of list){
  const eligible=valid.filter(p=>p.kind==='BUSINESS');
  const find=s=>eligible.find(p=>p.shop===s);
  const parent=find(cfg.parents[w.sales_shop]);
  const hq=valid.filter(p=>p.kind==='HQ');
  const fallback=hq.find(p=>p.shop===DEFAULT&&p.member_id==='derzon');
  const candidates=hq.filter(p=>p!==fallback);
  const primary=find(w.sales_shop)||(w.sales_shop===DEFAULT?fallback:null)||parent;
  const staff=candidates.filter(p=>p.shop===w.sales_shop||p.shop===DEFAULT||p.shop===parent?.shop);
  const first=primary||staff.find(p=>p.online)||fallback;
  if(!first)continue;
  const old=[primary,parent,...staff,fallback].find(p=>p&&p.member_id===w.assignee);
  const active=old||first;
  const immediate=!active.online&&!!(parent?.online||staff.some(p=>p.online)||fallback?.online);
  if(old?.online&&(!primary?.online||primary===old)){
   await db.query('UPDATE gm_dispatch_auto SET offline_since=NULL WHERE work_id=$1 AND offline_since IS NOT NULL',[w.work_id]);
   continue;
  }
  const x=await get(db,`INSERT INTO gm_dispatch_auto(work_id,offline_since) VALUES($1,CASE WHEN $2 THEN NULL ELSE now() END)
    ON CONFLICT(work_id) DO UPDATE SET offline_since=CASE WHEN $2 THEN NULL ELSE coalesce(gm_dispatch_auto.offline_since,now()) END
    RETURNING offline_since<=now()-make_interval(mins=>$3) AS overdue`,[w.work_id,!!active.online,cfg.minutes]);
  let chosen=active;
  if(primary?.online)chosen=primary;
  else if(immediate||x.overdue)chosen=(parent?.online&&parent)||staff.find(p=>p.free)||staff.find(p=>p.online)||(fallback?.online&&fallback)||first;
  if(chosen.member_id===w.assignee||(!chosen.online&&chosen.kind==='HQ'&&chosen!==fallback))continue;
  await manual().run(db,{id:'AUTO',hq:true},'assign',{order:w.order_no,mall,work:w.work_id,revision:w.revision,member:chosen.member_id,shop:chosen.shop,confirmed:true});
  await db.query('UPDATE gm_dispatch_auto SET owner_id=$2,offline_since=CASE WHEN $3 THEN NULL ELSE offline_since END WHERE work_id=$1',[w.work_id,chosen.member_id,!!chosen.online]);
 }
}
async function poll(db,actor,p,j,b){
 const {check,run,ready}=manual();
 check(p&&p.login===b.login&&String(p.id)===String(b.profile),'연결 계정을 확인하세요.',409);
 if(b.stop){await db.query('DELETE FROM gm_dispatch_presence WHERE profile_id=$1',[p.id]);return {};}
 const cfg=await get(db,'SELECT * FROM gm_dispatch_policy WHERE enabled FOR SHARE');
 if(!cfg)return {disabled:true};
 await db.query(`INSERT INTO gm_dispatch_presence SELECT $1,now(),changed_at FROM gm_dispatch_grant WHERE member_id=$2
  ON CONFLICT(profile_id) DO UPDATE SET seen=now(),grant_version=excluded.grant_version`,[p.id,actor.id]);
 // A heartbeat must never release a hold, claim work or start a checkout.
 if(b.heartbeat===true)return {heartbeat:true,busy:!!j};
 if(j){
  // A separate, pre-existing preview can resume without releasing the primary job.
  if(!b.previewOnly||p.mall!=='CPKR'||j.state!=='CHECKING'||j.vendor_no)return {busy:true};
  // Leave a manual review untouched. Only offer fresh work to a capable,
  // armed runner. No job claim, lock release or payment in this read.
  if(b.nextWhileManual===true&&!j.cost){
   const next=await get(db,ready+` AND a.order_no<>$4 AND w.requested_at>(SELECT created_at FROM gm_dispatch_job WHERE id=$5)
    AND a.received_item_count=1 AND a.actual_payment_amount>0
    AND NOT EXISTS(SELECT FROM gm_dispatch_auto WHERE job_id=$5)
    AND EXISTS(SELECT FROM gm_dispatch_payment WHERE shop=$2 AND preferred='MONEY' AND money_profile=$6)
    AND EXISTS(SELECT FROM gm_dispatch_auto x WHERE x.work_id=w.work_id AND x.owner_id=d.member_id
     AND NOT x.held AND x.job_id IS NULL AND x.quote IS NULL AND x.note IS NULL)
    AND NOT EXISTS(SELECT FROM gm_dispatch_job z WHERE z.order_no=a.order_no AND z.mall=a.mall_code)
    ORDER BY w.priority DESC,w.requested_at,w.work_id LIMIT 1 FOR UPDATE OF w,g,a SKIP LOCKED`,
    [p.mall,b.shop,actor.id,j.order_no,j.id,p.id]);
   if(next){
    const {amount}=await get(db,'SELECT actual_payment_amount amount FROM gm_auto_order WHERE auto_order_no=$1',[next.auto_order_no]);
    return {busy:true,preview:{order:next.order_no,current:String(j.id),revision:next.revision,amount:Number(amount),autoNext:true}};
   }
  }
  const row=await get(db,ready+` AND a.received_item_count=1 AND a.actual_payment_amount>0
   AND EXISTS(SELECT FROM gm_dispatch_auto x WHERE x.work_id=w.work_id AND x.held AND x.owner_id=d.member_id
    AND x.job_id IS NULL AND x.quote IS NULL AND x.note='주문서 준비 중 · 결제 금지')
   AND NOT EXISTS(SELECT FROM gm_dispatch_job z WHERE z.order_no=a.order_no AND z.mall=a.mall_code)
   AND a.order_no<>$4
   AND EXISTS(SELECT FROM gm_dispatch_log l WHERE l.actor=$3 AND l.action='prepareNext' AND l.details->>'order'=a.order_no
    AND l.details->>'profile'=$5 AND l.details->>'revision'=d.assigned_at::text)
   ORDER BY w.priority DESC,w.requested_at,w.work_id LIMIT 1 FOR UPDATE OF w,g,a SKIP LOCKED`,[p.mall,b.shop,actor.id,j.order_no,String(p.id)]);
  if(!row){
   const blocked=await get(db,`SELECT CASE
    WHEN EXISTS(SELECT FROM gm_dispatch_job z WHERE z.order_no=a.order_no AND z.mall=a.mall_code) THEN '기존 발주 작업 이력 확인 필요'
    WHEN x.owner_id IS DISTINCT FROM d.member_id THEN '예약 담당자 변경'
    WHEN x.quote IS NOT NULL OR x.job_id IS NOT NULL THEN '이전 발주 금액 또는 작업 확인 필요'
    WHEN NOT EXISTS(SELECT FROM gm_dispatch_log l WHERE l.actor=$3 AND l.action='prepareNext'
      AND l.details->>'order'=a.order_no AND l.details->>'profile'=$4 AND l.details->>'revision'=d.assigned_at::text)
      THEN '예약 당시 계정 또는 배정 시각 불일치'
    ELSE '주문 상태·배정·수량 확인 필요' END reason
   FROM gm_dispatch_auto x JOIN gm_dispatch_assignment d USING(work_id) JOIN gm_auto_order_work w USING(work_id)
   JOIN gm_auto_order a USING(auto_order_no)
   WHERE d.shop=$2 AND d.member_id=$3 AND a.mall_code=$1 AND x.held AND x.note='주문서 준비 중 · 결제 금지'
   AND w.work_status='READY' LIMIT 1`,[p.mall,b.shop,actor.id,String(p.id)]);
   return blocked?{busy:true,blocked:blocked.reason}:{busy:true};
  }
  const {amount}=await get(db,'SELECT actual_payment_amount amount FROM gm_auto_order WHERE auto_order_no=$1',[row.auto_order_no]);
  return {busy:true,preview:{order:row.order_no,current:String(j.id),revision:row.revision,amount:Number(amount)}};
 }
 if(b.previewOnly)return {busy:false};
 // Legacy explicit assignments carried a blank hold. Only restore clean ones,
 // never price, verification, cancellation or released-work holds.
 await db.query(`UPDATE gm_dispatch_auto x SET held=false,owner_id=$1
  FROM gm_dispatch_assignment d JOIN gm_auto_order_work w USING(work_id)
  JOIN gm_auto_order a USING(auto_order_no)
  WHERE x.work_id=d.work_id AND d.member_id=$1 AND d.shop=$2 AND w.admin_id=$1 AND (d.assigned_by<>'AUTO' OR x.owner_id=d.member_id)
   AND a.mall_code=$3 AND a.order_status='NOT_ORDERED' AND a.cancel_status='NONE' AND w.work_status='READY'
   AND x.held AND x.quote IS NULL AND x.note IS NULL AND x.job_id IS NULL
   AND NOT EXISTS(SELECT FROM gm_dispatch_job z WHERE z.order_no=a.order_no AND z.mall=a.mall_code)
   AND EXISTS(SELECT FROM gm_order g WHERE g.order_no=a.order_no AND upper(coalesce(g.customer_status,'')) !~ 'CANCEL|RETURN|REFUND|EXCHANGE' AND upper(g.payment_status)='PAID')`,[actor.id,b.shop,p.mall]);
 const w=await get(db,ready+` AND EXISTS(SELECT FROM gm_dispatch_auto x WHERE x.work_id=w.work_id AND owner_id=d.member_id AND NOT held AND job_id IS NULL)
  ORDER BY w.priority DESC,w.requested_at,w.work_id LIMIT 1 FOR UPDATE OF w,a,g SKIP LOCKED`,[p.mall,b.shop,actor.id]);
 if(!w)return {};
 await run(db,actor,'claim',{profile:p.id,login:p.login,work:w.work_id});
 const job=await get(db,"SELECT id FROM gm_dispatch_job WHERE work_id=$1 AND state='CHECKING'",[w.work_id]);

 return {jobId:job.id};
}
async function evaluateDetail(db,x,j,b,ok){
 const {check}=manual();
 const cost=b.cost;

  check(x.enabled&&j.mall==='CPKR'&&Number.isSafeInteger(cost)&&cost>0&&cost<=999999999999,'상품 가격 확인 필요',409);
  const items=(await db.query('SELECT pi_ii_vi,quantity FROM gm_auto_order_item WHERE auto_order_no=$1',[x.auto_order_no])).rows;
  check(items.length===1&&String(items[0].pi_ii_vi).replace(/^CPKR_/,'')===b.detail.sku&&
   /^\d+_\d+_\d+$/.test(b.detail.sku)&&Number(items[0].quantity)===b.detail.quantity&&
   Number.isSafeInteger(b.detail.unitPrice)&&b.detail.unitPrice>0&&cost===b.detail.unitPrice*b.detail.quantity,'상품 또는 수량 불일치',409);
  const amount=Number(x.amount);
  const over=Number.isSafeInteger(amount)&&amount>0&&cost>amount;
  const note=over?'발주 중지 · 주문 금액 '+amount.toLocaleString('ko-KR')+'원 초과 · 주문자에게 취소 요청 안내':
   ok?'상품 가격 확인 · 주문서 총액 확인 필요':'보류 · 마진 또는 주문 금액 확인 필요';
  if(over){
   const text='행사 종료 등으로 가격이 변경되어 주문하신 금액으로 상품을 제공하기 어렵습니다. 마이쇼핑에서 주문번호 '+j.order_no+'의 주문 취소를 신청해 주세요. 불편을 드려 죄송합니다.';
   await db.query('SELECT pg_advisory_xact_lock(hashtext($1))',[j.order_no]);
   const inserted=await db.query(`INSERT INTO gm_order_message(order_no,message_seq,message_type,direct_message,device_lang,received_yn,sent_at)
    SELECT $1::text,COALESCE(MAX(message_seq),0)+1,'DIRECT',$2::text,'ko-KR','N',CURRENT_TIMESTAMP
    FROM gm_order_message WHERE order_no=$1
    HAVING count(*) FILTER(WHERE message_type='DIRECT' AND direct_message=$2)=0 RETURNING message_seq`,[j.order_no,text]);
   if(inserted.rows.length)await require('./dispatch_notice').enqueue(db,j.order_no,inserted.rows[0].message_seq);
  }
 return {over,note};
}
// One assigned order, no claim, no checkout and no change to the automatic queue policy.
async function preflight(db,w,b){
 const {check}=manual();
 const x=await get(db,'SELECT actual_payment_amount AS amount,auto_order_no FROM gm_auto_order WHERE auto_order_no=$1',[w.auto_order_no]);
 const amount=Number(x.amount);
 check(Number.isSafeInteger(amount)&&amount>0&&amount===b.amount&&w.received_item_count==1,'주문 금액 또는 품목 확인 필요',409);
 const item=await get(db,`SELECT pi_ii_vi,quantity,COALESCE(NULLIF(to_jsonb(i)->>'product_url',''),
 (SELECT CASE WHEN count(*)=1 THEN min(o.product_url) END FROM gm_order_item o
 WHERE o.order_no=i.order_no AND o.pi_ii_vi=i.pi_ii_vi AND o.mall_code=i.mall_code)) AS product_url
 FROM gm_auto_order_item i WHERE auto_order_no=$1`,[w.auto_order_no]);
 await require('./dispatch_link')(db,w.order_no,item);
 check(item&&item.product_url,'주문과 일치하는 상품 주소가 필요합니다.',409);
 if(!b.detail)return {item,revision:w.revision,amount};
 check(b.revision===w.revision&&b.product_url===item.product_url,'배정 또는 상품 주소 변경',409);
 const {over,note}=await evaluateDetail(db,{...x,enabled:true},{mall:'CPKR',order_no:w.order_no},b,false);
 if(over){
  await db.query(`INSERT INTO gm_dispatch_auto(work_id,held,quote,note) VALUES($1,true,$2,$3)
   ON CONFLICT(work_id) DO UPDATE SET held=true,quote=EXCLUDED.quote,note=EXCLUDED.note`,[w.work_id,b.cost,note]);
 }
 return {over,note:over?note:'주문 금액 이내 · 가격 검사 종료 · 발주하지 않음'};
}
async function report(db,j,b){
 const {check}=manual();
 const x=await get(db,`SELECT a.actual_payment_amount AS amount,c.margin_bp,c.enabled,x.held,x.note,a.auto_order_no
 FROM gm_dispatch_auto x JOIN gm_auto_order_work w USING(work_id) JOIN gm_auto_order a USING(auto_order_no)
 CROSS JOIN gm_dispatch_policy c WHERE x.job_id=$1 FOR SHARE OF c`,[j.id]);
 check(x&&j.state==='CHECKING','자동 준비 대상이 아닙니다.',409);
 if(x.held)return {enabled:false,okToVerify:false,detailApproved:false,note:x.note};
 if(b.probe)return {enabled:x.enabled&&!!await get(db,"SELECT 1 FROM gm_dispatch_presence WHERE profile_id=$1 AND seen>now()-interval '150 seconds'",[j.profile_id])};
 const cost=b.cost;
 const ok=x.enabled&&Number.isSafeInteger(cost)&&cost>0&&cost<=999999999999&&Number.isSafeInteger(Number(x.amount))&&BigInt(cost)*10000n<=BigInt(Number(x.amount))*BigInt(10000-x.margin_bp);
 if(b.detail){
  const {over,note}=await evaluateDetail(db,x,j,b,ok);
  await db.query('UPDATE gm_dispatch_auto SET quote=$2,note=$3,held=$4 WHERE job_id=$1',[j.id,cost,note,over]);
  return {detailApproved:ok,okToVerify:false,note};
 }
 const note=ok?(b.estimate?'배송지 준비 중':'결제 대기 · 최종 금액과 배송지를 직접 확인하세요'):cost?'보류 · 마진 또는 금액 확인 필요':'보류 · '+String(b.reason||'공급처 화면 확인 필요').slice(0,130);
 await db.query('UPDATE gm_dispatch_auto SET quote=$2,note=$3 WHERE job_id=$1',[j.id,Number.isSafeInteger(cost)&&cost>0?cost:null,note]);
 return {okToVerify:ok,note};
}
async function tick(pool){
 const cfg=await get(pool,'SELECT enabled FROM gm_dispatch_policy');
 if(!cfg?.enabled)return;
 const pending=(await pool.query(`UPDATE gm_dispatch_inbox SET attempts=attempts+1,retry_at=now()+interval '1 minute'
 WHERE order_no IN (SELECT order_no FROM gm_dispatch_inbox WHERE NOT synced AND retry_at<=now() AND attempts<5 ORDER BY arrived LIMIT 10 FOR UPDATE SKIP LOCKED) RETURNING order_no`)).rows;
 for(const row of pending){
  try{
   const r=await require('./control_tower_service').ingestOrder(pool,row.order_no,{source:'dispatch-auto'});
   if(r.order_targets?.length)await pool.query('UPDATE gm_dispatch_inbox SET synced=true WHERE order_no=$1',[row.order_no]);
  }catch(e){console.error('[dispatch] sync',e.code||'failed');}
 }
 const db=await pool.connect();
 try{
  await db.query('BEGIN');
  if((await get(db,'SELECT pg_try_advisory_xact_lock(168,168) AS locked')).locked){
   for(const mall of ['CPKR','ALKR'])await route(db,mall);
  }
  await db.query('COMMIT');
  return pending.length===10;
 }catch(e){await db.query('ROLLBACK');throw e;}finally{db.release();}
}
function start(pool){
 require('./dispatch_notice').start(pool);
 let running=false,again=false;
 async function wake(){
  if(running){again=true;return;}
  running=true;
  try{if(await tick(pool))again=true;}catch(e){console.error('[dispatch] scheduling',e.code||'failed');}
  finally{running=false;if(again){again=false;setImmediate(wake);}}
 }
 setImmediate(wake);
 setInterval(wake,15000).unref();
 return wake;
}
module.exports={preflight,route,poll,hold,report,policy,start,tick};
