'use strict';
const crypto=require('node:crypto');
const router=require('express').Router();
const {valid,sameOrigin}=require('../../routes/admin_session_gate');
const {gmVerifyHash}=require('../../routes/GM_MEMBER_PASSWORD');
const {run,grant,check}=require('../services/manual_dispatch');
const sessions=new Map(),limits=new Map();
const hash=x=>crypto.createHash('sha256').update(x).digest('hex');
const secret=()=>crypto.randomBytes(32).toString('hex');
const cookie=(req,name)=>String(req.headers.cookie||'').match(new RegExp('(?:^|; *)__Host-gmd_'+name+'=([0-9a-f]{64})(?:;|$)'))?.[1];
function set(res,name,value,seconds){
 res.cookie('__Host-gmd_'+name,value,{httpOnly:true,secure:true,sameSite:'strict',path:'/',maxAge:seconds*1000});
}
setInterval(()=>{
 for(const map of [sessions,limits])for(const [k,v] of map)if(v.exp<Date.now())map.delete(k);
},60000).unref();
router.post('/:action',async(req,res)=>{
 res.set('Cache-Control','no-store');
 if(!sameOrigin(req)||!req.is('application/json'))return res.sendStatus(403);
 const action=req.params.action,b=req.body||{},pool=req.app.locals.pool;
 const key=hash(cookie(req,'session')||'');
 let db;
 try{
  if(action==='logout'){
   sessions.delete(key);set(res,'session','',0);
   return res.json({ok:true});
  }
  let s=sessions.get(key);
  // A valid HQ cookie never substitutes for an operator login.
  if(['priceNotice','payerConfirm','policy','selection','assign','admin','grant','disable','release','reconcile','paidImport','savePayment'].includes(action)){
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
   const granted=await grant(pool,b.member);
   limits.delete(ip);sessions.delete(key);
   const token=secret();
   sessions.set(hash(token),{id:b.member,loginAt:now,version:String(granted.changed_at),exp:now+3600000});
   set(res,'session',token,3600);
   return res.json({ok:true});
  }
  if(s?.exp<=Date.now())s=null;
  if(!s && cookie(req,'session')){set(res,'session','',0);check(false,'발주 세션이 만료됐습니다. 다시 로그인하세요.',401);}
  const id=s?.id;
  check(id,'로그인이 필요합니다.',401);
  let browser=cookie(req,'browser');
  if(!browser){
   check(['identity','view'].includes(action),'현재 브라우저 등록을 확인하세요.',403);
   browser=secret();set(res,'browser',browser,31536000);
  }
  const actor={id,version:s?.version,hq:false,browser:hash(browser),
   recentLogin:Date.now()-s.loginAt<600000};
  if(action==='identity')return res.json({ok:true,id,hq:actor.hq,operator:!!s});
  db=await pool.connect();
  await db.query('BEGIN');
  const data=await run(db,actor,action,b);
  await db.query('COMMIT');
  if(action==='poll'&&!b.stop&&!data.disabled&&sessions.get(key)===s&&s.exp>Date.now()&&s.exp<Date.now()+1800000){
   s.exp=Date.now()+3600000;
   set(res,'session',cookie(req,'session'),3600);
  }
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
