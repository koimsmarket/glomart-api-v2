'use strict';
const router=require('express').Router();
const {randomBytes,randomUUID,createHash}=require('node:crypto');
const {valid,sameOrigin}=require('./admin_session_gate');
const {gmVerifyHash}=require('./GM_MEMBER_PASSWORD');
const shop=require('../services/shop_translation');
const fill=require('../services/product/i18n_fill');
const dynamic=require('../services/product/dynamic_translation');
const cookie='__Host-gmTranslator';
const digest=x=>createHash('sha256').update(x).digest('hex');
const options={httpOnly:true,sameSite:'strict',secure:true,path:'/'};
const persistent={...options,maxAge:400*86400000};
const limits=new Map();
setInterval(()=>{for(const [k,v] of limits)if(v.until<Date.now())limits.delete(k);},60000).unref();
const eligible=`FROM gm_shop_translation g JOIN (${shop.owners}) o USING(shop,member_id)
 JOIN gm_member m ON m.member_id=g.member_id`;
router.post('/:action',async(req,res)=>{
 res.set('Cache-Control','no-store');
 const fail=(code,error)=>res.status(code).json({error});
 if(!sameOrigin(req)||!req.is('application/json'))return fail(403,'접근할 수 없습니다.');
 const {action}=req.params,b=req.body||{},pool=req.app.locals.pool;
 try{
  if(['list','configure'].includes(action)){
   if(!valid(req))return fail(403,'본사 관리자 인증이 필요합니다.');
   if(action==='configure'&&!await shop.configure(pool,b))return fail(400,'사업자와 역할 및 기기를 확인하세요.');
   return res.json({shops:await shop.list(pool)});
  }
  if(action==='login'){
   let counter=limits.get(req.ip);
   if(!counter||counter.until<Date.now())limits.set(req.ip,counter={n:0,until:Date.now()+900000});
   if(++counter.n>10)return fail(429,'잠시 후 다시 시도하세요.');
   if(typeof b.member!=='string'||!b.member||b.member.length>64||typeof b.password!=='string'||b.password.length>256||
      !shop.kinds.includes(b.device)||b.consent!==true)return fail(400,'입력값을 확인하세요.');
   const rows=(await pool.query(`SELECT g.shop,g.roles,m.password_hash ${eligible}
    WHERE g.member_id=$1 AND $2=ANY(g.devices) AND ($3='' OR g.shop=$3)`,[b.member,b.device,String(b.shop||'')])).rows;
   const r=rows[0];
   if(!r||!await gmVerifyHash(b.password,r.password_hash))return fail(401,'ID, 비밀번호 또는 승인된 기기를 확인하세요.');
   if(rows.length>1)return fail(400,'여러 샵이 등록되어 있습니다. 샵 코드를 입력하세요.');
   const token=randomBytes(32).toString('hex');
   const browser=(req.headers.cookie||'').match(/(?:^|; *)__Host-gmd_browser=([0-9a-f]{64})(?:;|$)/)?.[1]||randomBytes(32).toString('hex');
   const db=await pool.connect();
   try{
   await db.query('BEGIN');
   const device=await require('../services/business_devices').register(db,b.member,digest(browser),b.device==='pc'?'PC':'모바일');
   const created=await db.query(`INSERT INTO gm_shop_translator(shop,device,worker,digest,expires)
     SELECT g.shop,$2,$3,$4,'infinity'::timestamptz ${eligible}
     WHERE g.shop=$1 AND g.member_id=$5 AND $2=ANY(g.devices) AND m.password_hash=$6 FOR SHARE OF g
     ON CONFLICT(shop,device) DO UPDATE SET worker=excluded.worker,digest=excluded.digest,expires=excluded.expires,cookie_refreshed_at=now(),
      seen=now(),state='ready',next_poll=NULL`,[r.shop,b.device,randomUUID(),digest(token),b.member,r.password_hash]);
   if(!created.rowCount)throw Object.assign(Error(),{status:403});
   await db.query('UPDATE gm_biz_device SET translator=$2 WHERE id=$1',[device.id,digest(token)]);
   await db.query('COMMIT');
   }catch(e){await db.query('ROLLBACK');if(e.status===403)return fail(403,'기기 승인 상태를 확인하세요.');throw e;}finally{db.release();}
   res.cookie('__Host-gmd_browser',browser,persistent);
   res.cookie(cookie,token,persistent);
   return res.json({shop:r.shop,roles:r.roles,device:b.device});
  }
  const token=(req.headers.cookie||'').match(/(?:^|; *)__Host-gmTranslator=([0-9a-f]{64})(?:;|$)/)?.[1]||'';
  const mobile=req.get('X-Glomart-Business')==='mobile';
  let hash=digest(token);
  if(mobile){
   if(!['info','next','error','save'].includes(action))return fail(403,'지원 요청이 아닙니다.');
   const sid=(req.headers.cookie||'').match(/(?:^|; *)__Host-gmd_session=([0-9a-f]{64})(?:;|$)/)?.[1];
   const browser=(req.headers.cookie||'').match(/(?:^|; *)__Host-gmd_browser=([0-9a-f]{64})(?:;|$)/)?.[1];
   if(!sid||!browser)return fail(401,'사업자 로그인이 필요합니다.');
   hash=digest('dispatch-mobile:'+sid);
   const scope=`SELECT g.shop,d.id ${eligible}
    JOIN gm_dispatch_grant a ON a.member_id=g.member_id AND a.shop=g.shop AND a.enabled
    JOIN gm_dispatch_session s ON s.member_id=a.member_id AND s.grant_version=a.changed_at
    JOIN gm_biz_device d ON d.member_id=s.member_id AND d.browser_hash=s.browser_hash AND NOT d.blocked
    WHERE s.digest=$1 AND s.browser_hash=$2 AND 'mobile'=ANY(g.devices) AND cardinality(g.roles)>0
    AND m.password_hash IS NOT NULL
    AND NOT EXISTS(SELECT 1 FROM gm_biz_account x WHERE x.member_id=g.member_id AND x.paused AND x.master IS DISTINCT FROM d.id)
    AND NOT EXISTS(SELECT 1 FROM gm_biz_shop x WHERE x.shop=g.shop AND x.paused)`;
   const args=[digest(sid),digest(browser),hash];
   if(action==='info'){
    const result=await pool.query(`WITH permitted AS (${scope} FOR SHARE OF g,a,s),
     registered AS (INSERT INTO gm_shop_translator AS t(shop,device,worker,digest,expires)
      SELECT shop,'mobile',$4,$3,'infinity'::timestamptz FROM permitted WHERE true
      ON CONFLICT(shop,device) DO UPDATE SET digest=excluded.digest,expires=excluded.expires,
       worker=CASE WHEN t.digest=excluded.digest THEN t.worker ELSE excluded.worker END,seen=now()
      WHERE t.digest=excluded.digest OR t.seen<now()-interval '90 seconds' OR t.state='paused'
       OR EXISTS(SELECT 1 FROM gm_biz_device dev JOIN permitted p ON p.id=dev.id WHERE dev.translator=t.digest)
      RETURNING shop)
     UPDATE gm_biz_device d SET translator=$3 FROM permitted p JOIN registered USING(shop)
     WHERE d.id=p.id AND NOT d.blocked`,[...args,randomUUID()]);
    if(!result.rowCount)return fail(403,'휴대폰 번역 권한 또는 다른 기기 연결을 확인하세요.');
   }else if(!(await pool.query(scope+' AND d.translator=$3',args)).rowCount)return fail(403,'번역 기기 연결을 확인하세요.');
  }
  if(action==='logout'){
   await pool.query('DELETE FROM gm_shop_translator WHERE digest=$1',[hash]);
   res.clearCookie(cookie,options);return res.json({});
  }
  const {rows:[w]}=await pool.query(`SELECT w.worker,g.shop,g.roles,w.device,w.state,
   (w.cookie_refreshed_at IS NULL OR w.cookie_refreshed_at<=now()-interval '1 day') AS renew ${eligible}
   JOIN gm_shop_translator w ON w.shop=g.shop AND w.device=ANY(g.devices)
   WHERE w.digest=$1 AND w.expires>now()
   AND NOT EXISTS(SELECT 1 FROM gm_biz_account a WHERE a.member_id=g.member_id AND a.paused AND NOT EXISTS(SELECT 1 FROM gm_biz_device d WHERE d.id=a.master AND d.translator=w.digest))
   AND NOT EXISTS(SELECT 1 FROM gm_biz_shop s WHERE s.shop=g.shop AND s.paused) AND m.password_hash IS NOT NULL`,[hash]);
  if(!w)return fail(401,'기기 로그인이 필요합니다.');
  if(w.renew&&!mobile){
   const refreshed=await pool.query('UPDATE gm_shop_translator SET cookie_refreshed_at=now() WHERE worker=$1 AND digest=$2',[w.worker,hash]);
   if(!refreshed.rowCount)return fail(401,'기기 로그인이 필요합니다.');
   res.cookie(cookie,token,persistent);
  }
  const mark=async state=>pool.query('UPDATE gm_shop_translator SET seen=now(),state=$2 WHERE worker=$1',[w.worker,state]);
  if(action==='info')return res.json({shop:w.shop,device:w.device,roles:w.roles,paused:w.state==='paused'});
  if(['paused','error'].includes(action)){await mark(action);return res.json({});}
  if(action==='next'){
   const lock=await pool.query("UPDATE gm_shop_translator SET next_poll=now()+interval '2 seconds' WHERE worker=$1 AND (next_poll IS NULL OR next_poll<=now())",[w.worker]);
   if(!lock.rowCount)return res.json({});
   const revision=dynamic.revision();
   let task,tasks;
   const batch=mobile&&b.batch===true;
   if(w.roles.includes('dynamic')){
    tasks=(await dynamic.claimCatalog(pool,w.worker,batch)).tasks?.map(t=>({kind:'dynamic',...t}));
    task=tasks?.[0];
   }
   const checkedFill=!task&&w.roles.includes('fill')&&!pool.waitingCount&&!pool.__gmSearchPriorityActive;
   if(checkedFill)
    task=await shop.reserve(pool,w.worker,fill);
   const changed=await pool.query(`UPDATE gm_shop_translator SET seen=now(),state=$2,
    last_dynamic_poll=CASE WHEN $3 THEN now() ELSE last_dynamic_poll END,
    last_fill_poll=CASE WHEN $4 THEN now() ELSE last_fill_poll END WHERE worker=$1`,
    [w.worker,task?.kind||'idle',w.roles.includes('dynamic'),checkedFill]);
   if(changed.rowCount&&!task&&b.wait===true&&w.roles.includes('dynamic')){
    // No DB connection or task lease held while the shop is idle.
    const controller=new AbortController();
    res.once('close',()=>controller.abort());
    await dynamic.waitForWork(10000,controller.signal,revision);
    if(controller.signal.aborted)return;
    // A fast wake must not run into this poll's own two-second throttle.
    if(batch)await pool.query("UPDATE gm_shop_translator SET next_poll=NULL WHERE worker=$1 AND state='idle'",[w.worker]);
    // The next request revalidates the device and current business owner.
    return res.json({waited:true});
   }
   return res.json(changed.rowCount?(batch&&tasks?.length?{tasks}:{task}):{});
  }
  if(mobile&&action==='save'&&b.kind==='dynamic'&&w.roles.includes('dynamic')&&Array.isArray(b.results)){
   const rows=b.results;
   if(!rows.length||rows.length>dynamic.catalogCapacity||new Set(rows.map(r=>String(r?.id))).size!==rows.length||
    rows.some(r=>!r||!/^\d{1,18}$/.test(String(r.id))||typeof r.token!=='string'||r.token!==rows[0].token||
     typeof r.text!=='string'||!r.text.trim()||r.text.length>require('../services/product/detail_i18n').maxTranslation))
    return fail(400,'번역 묶음을 확인하세요.');
   const n=await dynamic.settleCatalog(pool,w.worker,rows);
   if(!n)return fail(409,'작업 배정이 만료되었습니다.');
   await pool.query(`UPDATE gm_shop_translator SET seen=now(),state='idle',saved=saved+$2,
    dynamic_saved=dynamic_saved+$2,last_save=now(),next_poll=NULL WHERE worker=$1`,[w.worker,n]);
   return res.json({saved:n});
  }
  if(action==='save'&&w.roles.includes(b.kind)&&typeof b.text==='string'&&b.text.trim()&&b.text.length<=require('../services/product/detail_i18n').maxTranslation){
   let n;
   if(b.kind==='fill'&&typeof b.ticket==='string'&&/^[0-9a-f-]{36}$/.test(b.ticket))n=await shop.finish(pool,w.worker,b,fill);
   if(b.kind==='dynamic'&&/^\d{1,18}$/.test(String(b.id))&&typeof b.token==='string'){
    const result=await dynamic.settle(pool,{workerId:w.worker,id:b.id,token:b.token,text:b.text});
    if(result.completed)n=1;
   }
   if(n==null)return fail(409,'작업 배정이 만료되었습니다.');
   await pool.query(`UPDATE gm_shop_translator SET seen=now(),state='idle',saved=saved+$2,
    next_poll=CASE WHEN $4 THEN NULL ELSE next_poll END,
    last_save=CASE WHEN $2::bigint>0 THEN now() ELSE last_save END,
    fill_saved=fill_saved+CASE WHEN $3='fill' THEN $2::bigint ELSE 0 END,
    dynamic_saved=dynamic_saved+CASE WHEN $3='dynamic' THEN $2::bigint ELSE 0 END WHERE worker=$1`,[w.worker,n,b.kind,mobile&&w.roles.includes('dynamic')]);
   return res.json({saved:n});
  }
  return fail(400,'요청을 확인하세요.');
 }catch(e){console.warn('[shop-translation]',e.code||e.name);return fail(503,e.message==='FULL_SCAN_REQUIRED'?'빌더에서 전체 재카운트가 필요합니다.':'일시적으로 처리할 수 없습니다.');}
});
module.exports=router;
