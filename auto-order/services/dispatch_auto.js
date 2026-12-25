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
  const first=primary||staff.find(p=>p.online)||fallback||staff[0];
  if(!first)continue;
  const old=[primary,parent,...staff,fallback].find(p=>p&&p.member_id===w.assignee);
  const active=old||first;
  if(old?.online&&(!primary?.online||primary===old)){
   await db.query('UPDATE gm_dispatch_auto SET offline_since=NULL WHERE work_id=$1 AND offline_since IS NOT NULL',[w.work_id]);
   continue;
  }
  const x=await get(db,`INSERT INTO gm_dispatch_auto(work_id,offline_since) VALUES($1,CASE WHEN $2 THEN NULL ELSE now() END)
    ON CONFLICT(work_id) DO UPDATE SET offline_since=CASE WHEN $2 THEN NULL ELSE coalesce(gm_dispatch_auto.offline_since,now()) END
    RETURNING offline_since<=now()-make_interval(mins=>$3) AS overdue`,[w.work_id,!!active.online,cfg.minutes]);
  let chosen=active;
  if(primary?.online)chosen=primary;
  else if(x.overdue)chosen=(parent?.online&&parent)||staff.find(p=>p.free)||staff.find(p=>p.online)||(fallback?.online&&fallback)||first;
  if(chosen.member_id===w.assignee)continue;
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
 if(j)return {busy:true};
 const w=await get(db,ready+` AND EXISTS(SELECT FROM gm_dispatch_auto x WHERE x.work_id=w.work_id AND owner_id=d.member_id AND NOT held AND job_id IS NULL)
  ORDER BY w.priority DESC,w.requested_at,w.work_id LIMIT 1 FOR UPDATE OF w,a,g SKIP LOCKED`,[p.mall,b.shop,actor.id]);
 if(!w)return {};
 await run(db,actor,'claim',{profile:p.id,login:p.login,work:w.work_id});
 const job=await get(db,"SELECT id FROM gm_dispatch_job WHERE work_id=$1 AND state='CHECKING'",[w.work_id]);

 return {jobId:job.id};
}
async function report(db,j,b){
 const {check}=manual();
 const x=await get(db,`SELECT a.actual_payment_amount AS amount,c.margin_bp,c.enabled
 FROM gm_dispatch_auto x JOIN gm_auto_order_work w USING(work_id) JOIN gm_auto_order a USING(auto_order_no)
 CROSS JOIN gm_dispatch_policy c WHERE x.job_id=$1 FOR SHARE OF c`,[j.id]);
 check(x&&j.state==='CHECKING','자동 준비 대상이 아닙니다.',409);
 if(b.probe)return {enabled:x.enabled&&!!await get(db,"SELECT 1 FROM gm_dispatch_presence WHERE profile_id=$1 AND seen>now()-interval '150 seconds'",[j.profile_id])};
 const cost=b.cost;
 const ok=x.enabled&&Number.isSafeInteger(cost)&&cost>0&&cost<=999999999999&&Number.isSafeInteger(Number(x.amount))&&BigInt(cost)*10000n<=BigInt(Number(x.amount))*BigInt(10000-x.margin_bp);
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
 }catch(e){await db.query('ROLLBACK');throw e;}finally{db.release();}
}
function start(pool){
 let running=false;
 setInterval(async()=>{if(running)return;running=true;
  try{await tick(pool);}catch(e){console.error('[dispatch] scheduling',e.code||'failed');}finally{running=false;}
 },15000).unref();
}
module.exports={route,poll,hold,report,policy,start,tick};
