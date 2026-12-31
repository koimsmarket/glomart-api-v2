'use strict';
const crypto=require('node:crypto');
const router=require('express').Router();
const {valid,sameOrigin}=require('../../routes/admin_session_gate');
const {gmVerifyHash}=require('../../routes/GM_MEMBER_PASSWORD');
const {run,grant,check}=require('../services/manual_dispatch');
const cookieSeconds=400*86400,limits=new Map();
const hash=x=>crypto.createHash('sha256').update(x).digest('hex');
const secret=()=>crypto.randomBytes(32).toString('hex');
const cookie=(req,name)=>String(req.headers.cookie||'').match(new RegExp('(?:^|; *)__Host-gmd_'+name+'=([0-9a-f]{64})(?:;|$)'))?.[1];
function set(res,name,value,seconds){
 res.cookie('__Host-gmd_'+name,value,{httpOnly:true,secure:true,sameSite:'strict',path:'/',maxAge:seconds*1000});
}
setInterval(()=>{
 for(const [k,v] of limits)if(v.exp<Date.now())limits.delete(k);
},60000).unref();
router.post('/:action',async(req,res)=>{
 res.set('Cache-Control','no-store');
 if(!sameOrigin(req)||!req.is('application/json'))return res.sendStatus(403);
 const action=req.params.action,b=req.body||{},pool=req.app.locals.pool;
 const tokenCookie=cookie(req,'session'),browserCookie=cookie(req,'browser');
 let db;
 try{
  if(action==='hqDelegations'){
   check(valid(req));
   const {rows}=await pool.query("SELECT shop,state FROM gm_cancel_delegation ORDER BY shop");
   return res.json({ok:true,shops:rows});
  }
  if(action==='hqLedger'){
   check(valid(req));
   return res.json(await require('../services/dispatch_ledger').read(pool,null,b));
  }
  if(action==='hqBoard'){
   check(valid(req),'본사 관리자 로그인이 필요합니다.',403);
   return res.json(await require('../services/dispatch_board')(pool,null,b));
  }
  if(action==='hqAttention'){
   check(valid(req),'본사 관리자 로그인이 필요합니다.',403);
   return res.json(await require('../services/dispatch_attention')(pool));
  }
  if(action==='liveProbe'){
   check(valid(req),'본사 관리자 로그인이 필요합니다.',403);
   const tag=crypto.randomBytes(4).toString('hex');
   const signal=kind=>pool.query("SELECT pg_notify('gm_dispatch_live',$1)",['probe:'+kind+':'+tag]);
   await signal('paid');
   await signal('assign');
   setTimeout(()=>signal('cancel').catch(()=>console.warn('[dispatch] probe failed')),2500).unref();
   return res.json({ok:true,tag});
  }
  if(action==='hqLive'){
   check(valid(req),'본사 관리자 로그인이 필요합니다.',403);
   return require('../services/dispatch_live').subscribe(res,null,()=>valid(req),b.probe===true);
  }
  if(action==='logout'){
   if(tokenCookie)await pool.query('DELETE FROM gm_dispatch_session WHERE digest=$1',[hash(tokenCookie)]);
   set(res,'session','',0);
   return res.json({ok:true});
  }
  // A valid HQ cookie never substitutes for an operator login.
  if(['priceNotice','payerConfirm','policy','selection','assign','admin','grant','disable','release','reconcile','paidImport','hqShipment','savePayment'].includes(action)){
   check(valid(req),'본사 관리자 로그인이 필요합니다.',403);
   db=await pool.connect();
   await db.query('BEGIN');
   const data=await run(db,{hq:true,id:'HQ'},action,b);
   await db.query('COMMIT');
   return res.json({...data,ok:true});
  }
  if(action==='login'){
   const ip=req.ip,now=Date.now();
   let l=limits.get(ip);
   if(!l||l.exp<=now)limits.set(ip,l={count:0,exp:now+900000});
   check(++l.count<=6,'잠시 후 다시 로그인하세요.',429);
   check(typeof b.member==='string'&&b.member.length<=64&&typeof b.password==='string'&&b.password.length<=256,'입력값을 확인하세요.',400);
   const row=(await pool.query(`SELECT password_hash FROM gm_member JOIN gm_dispatch_grant USING(member_id)
     WHERE member_id=$1 AND enabled`,[b.member])).rows[0];
   check(row?.password_hash&&await gmVerifyHash(b.password,row.password_hash),'발주 권한 또는 로그인 정보를 확인하세요.',401);
   const token=secret(),browser=browserCookie||secret();
   db=await pool.connect();
   await db.query('BEGIN');
   await grant(db,b.member);
   await require('../../services/business_devices').register(db,b.member,hash(browser),/Android|Mobile/i.test(req.get('user-agent')||'')?'모바일':'PC');
   // Rotate this profile only. Keep PostgreSQL precision for the grant version.
   const saved=await db.query(`INSERT INTO gm_dispatch_session
     (digest,browser_hash,member_id,grant_version)
     SELECT $1,$2,g.member_id,g.changed_at
     FROM gm_dispatch_grant g JOIN gm_member m USING(member_id)
     WHERE g.member_id=$3 AND g.enabled AND m.password_hash=$4
     ON CONFLICT(browser_hash) DO UPDATE SET digest=excluded.digest,member_id=excluded.member_id,
       grant_version=excluded.grant_version,login_at=excluded.login_at,cookie_refreshed_at=now()
     RETURNING member_id`,[hash(token),hash(browser),b.member,row.password_hash]);
   check(saved.rows.length===1,'로그인 정보를 다시 확인하세요.',401);
   await db.query('COMMIT');
   limits.delete(ip);
   set(res,'browser',browser,cookieSeconds);
   set(res,'session',token,cookieSeconds);
   return res.json({ok:true});
  }
  check(tokenCookie&&browserCookie,'로그인이 필요합니다.',401);
  const browserHash=hash(browserCookie);
  const s=(await pool.query(`SELECT s.member_id AS id,g.changed_at,g.shop,
     s.cookie_refreshed_at<=now()-interval '1 day' AS renew,
     s.login_at>now()-interval '10 minutes' AS recent
     FROM gm_dispatch_session s JOIN gm_dispatch_grant g USING(member_id)
     WHERE s.digest=$1 AND s.browser_hash=$2
       AND g.enabled AND g.changed_at=s.grant_version`,[hash(tokenCookie),browserHash])).rows[0];
  check(s,'발주 세션이 만료됐거나 권한이 변경됐습니다. 다시 로그인하세요.',401);
  // Only refresh browser storage. Never renew the recent-password check.
  if(s.renew){
   const refreshed=await pool.query('UPDATE gm_dispatch_session SET cookie_refreshed_at=now() WHERE digest=$1 RETURNING member_id',[hash(tokenCookie)]);
   check(refreshed.rows.length,'다시 로그인하세요.',401);
   set(res,'browser',browserCookie,cookieSeconds);
   set(res,'session',tokenCookie,cookieSeconds);
  }
  const actor={id:s.id,version:String(s.changed_at),hq:false,browser:browserHash,recentLogin:s.recent};
  if(action==='shipmentNext'){
   const profile=(await pool.query("SELECT id FROM gm_dispatch_profile WHERE enabled AND browser_hash=$1 AND member_id=$2 AND mall='CPKR'",[browserHash,s.id])).rows[0];
   check(profile);
   await require('../services/shipment_refresh').wait(profile.id);
  }
  if(action==='liveAttention'){
   const g=await grant(pool,s.id);
   return res.json(await require('../services/dispatch_attention')(pool,{id:s.id,shop:g.shop}));
  }
  if(action==='live'){
   const member=await grant(pool,s.id);
   if(b.standby===true&&b.probe!==true)req.app.locals.wakeDispatch?.();
   const digest=hash(tokenCookie),shop=member.shop;
   return require('../services/dispatch_live').subscribe(res,{id:s.id,shop,digest},async()=>{
    const ok=await pool.query(`SELECT 1 FROM gm_dispatch_session s JOIN gm_dispatch_grant g USING(member_id)
     WHERE s.digest=$1 AND s.browser_hash=$2 AND g.enabled AND g.changed_at=s.grant_version
      AND g.member_id=$3 AND g.shop=$4 AND NOT EXISTS(SELECT 1 FROM gm_biz_shop WHERE shop=g.shop AND paused)`,[digest,browserHash,s.id,shop]);
    return !!ok.rows.length;
   },b.probe===true&&s.id==='derzon'&&shop==='AG000001');
  }
  if(action==='pushProbe'){
   check(s.id==='derzon'&&b.test===true);
   return res.json(await require('../services/dispatch_push').probe(pool,s.id));
  }
  if(action==='returnPolicy'){
   const shopKey='dispatch_mode_'+s.shop.toLowerCase();
   const {rows}=await pool.query("SELECT config_key,config_value FROM gm_runtime_config WHERE config_key IN ('dispatch_return_seconds','dispatch_execution_mode',$1) AND enabled",[shopKey]);
   const raw=rows.find(x=>x.config_key==='dispatch_return_seconds')?.config_value;
   const override=rows.find(x=>x.config_key===shopKey&&['foreground','background'].includes(x.config_value));
   const dispatchMode=(override||rows.find(x=>x.config_key==='dispatch_execution_mode'))?.config_value==='background'?'background':'foreground';
   const seconds=/^(0|[1-9]\d{0,3})$/.test(raw)&&Number(raw)<=3600?Number(raw):60;
   return res.json({ok:true,seconds,dispatchMode,dispatchSource:override?'shop':'global',shop:s.shop});
  }
  if(action==='identity')return res.json({ok:true,id:s.id,hq:false,operator:true});
  db=await pool.connect();
  await db.query('BEGIN');
  const active=await db.query('SELECT member_id FROM gm_dispatch_session WHERE digest=$1 AND browser_hash=$2 FOR SHARE',[hash(tokenCookie),browserHash]);
  check(active.rows[0]?.member_id===s.id,'기기 사용이 중지되었습니다.',401);
  const policy=(await db.query('SELECT paused,dispatch_paused FROM gm_biz_shop WHERE shop=$1 FOR SHARE',[s.shop])).rows[0];
  if(policy?.paused||policy?.dispatch_paused){
   if(action==='poll'){await db.query('COMMIT');return res.json({ok:true,disabled:true});}
   check(['receipt','done','report','paymentPrompt','receiptBinding','runnerShipment','cardTax'].includes(action)||(!policy.paused&&!['prepareNext','preflight','verify','bindCheckout','claim','bind','profileReconnect'].includes(action)),'샵 관리자가 사용을 중지했습니다.');
  }
  if(action==='nightShipments')check(!policy?.paused&&!policy?.dispatch_paused&&req.get('host')==='biz.glomart.kr');
  if(action==='mobilePreview'){
   check(!policy?.paused&&!policy?.dispatch_paused&&req.get('host')==='biz.glomart.kr'&&b.mode==='PREVIEW_ONLY');
   const runner=require('../services/mobile_preview');
   const profile=process.env.GM_MOBILE_PREVIEW_PROFILE;
   const result=b.job!==undefined?await runner.recheck(db,actor,run,profile,b):await runner.preview(db,actor,run,profile);
   await db.query('COMMIT');
   return res.json({...result,ok:true});
  }
  if(action==='board'){
   const member=await grant(db,s.id);
   check(String(member.changed_at)===actor.version,'다시 로그인하세요.',401);
   const result=await require('../services/dispatch_board')(db,member,b);
   await db.query('COMMIT');
   return res.json(result);
  }
  if(action==='catalog'){
   const g=await grant(db,s.id);
   check(req.get('host')==='biz.glomart.kr'&&g.shop===s.shop&&!policy?.paused&&String(g.changed_at)===actor.version);
   const catalog=require('../../services/product/web_catalog');
   if(b.op==='claim'){
    const wait=catalog.watch(s.shop);
    const response=await catalog.claim(db,s.shop,browserHash);
    await db.query('COMMIT');db.release();db=null;
    if(response.task)catalog.warmSearch(pool,response.task);
    if(!response.task&&b.wait===true){
     await wait(res);
     if(res.destroyed)return;
     return res.json({waited:true});
    }
    return res.json(response);
   }
   if(b.op==='verification'){
    const response=await catalog.verification(db,s.shop,browserHash,b);
    await db.query('COMMIT');return res.json(response);
   }
   const job=await catalog.accept(db,s.shop,browserHash,b);
   await db.query('COMMIT');db.release();db=null;
   return res.json(await catalog.finish(pool,job,b));
  }
  const data=await run(db,actor,action,b);
  await db.query('COMMIT');
  if(action==='runnerShipment')require('../services/shipment_refresh').committed(b);
  return res.json({...data,ok:true});
 }catch(e){
  if(db)await db.query('ROLLBACK').catch(()=>{});
  if(e.code==='23505')return res.status(409).json({error:'이미 등록된 계정, 프로필 또는 주문입니다.'});
  if(e.status===400||e.status===401||e.status===403||e.status===409||e.status===429)return res.status(e.status).json({error:e.message});
  console.error('[dispatch]',action,e.code||'INTERNAL');
  return res.status(500).json({error:'처리 결과를 확인할 수 없습니다. 다시 결제하지 말고 주문 내역을 확인하세요.'});
 }finally{db?.release();}
});
module.exports=router;
