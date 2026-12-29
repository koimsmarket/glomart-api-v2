'use strict';
const {gmVerifyHash}=require('./GM_MEMBER_PASSWORD');
const {register,actor,view,change,check,hash,random,one,scopes,audit,clearPresence}=require('../services/business_devices');
const failures=new Map();
const options={httpOnly:true,secure:true,sameSite:'strict',path:'/',maxAge:365*86400000};
function read(req,name){return (req.headers.cookie||'').split(';').map(x=>x.trim()).find(x=>x.startsWith(name+'='))?.slice(name.length+1);}
async function password(req,u,pw,stored){
 const key=req.ip+':'+u,now=Date.now();
 for(const [k,v] of failures)if(v.until<now)failures.delete(k);
 const v=failures.get(key)||{n:0,until:now+900000};
 failures.set(key,v);
 check(++v.n<=6,'잠시 후 다시 시도하세요.',429);
 check(typeof pw==='string'&&pw.length<=256&&stored&&await gmVerifyHash(pw,stored),'로그인 정보를 확인하세요.',403);
 failures.delete(key);
}
async function work(db,d,b,strong){
 const a=(await scopes(db,d.who)).find(x=>x.shop===b.shop);
 const k=b.action;
 check(a&&!a.paused&&(a.owner||a.permissions.includes(k)));
 if(k==='dispatch'){
  check(strong&&typeof b.stop==='boolean');
  await db.query(`INSERT INTO gm_biz_shop(shop,owner_id,dispatch_paused) VALUES($1,$2,$3)
   ON CONFLICT(shop) DO UPDATE SET dispatch_paused=$3 WHERE gm_biz_shop.owner_id=$2 AND NOT gm_biz_shop.paused`,[a.shop,a.holder,b.stop]);
  if(b.stop)await clearPresence(db,a.shop);
  await audit(db,d,b.stop?'dispatchOff':'dispatchOn',a.shop);
  return {note:b.stop?'신규 자동발주 중지':'자동발주 제한 해제'};
 }
 if(k==='orders'){
  const rows=(await db.query(`SELECT a.order_no,a.order_status,w.work_status AS process_status FROM gm_auto_order a
   JOIN gm_auto_order_work w USING(auto_order_no) JOIN gm_dispatch_assignment d USING(work_id)
   WHERE d.shop=$1 AND w.work_type='ORDER' ORDER BY d.assigned_at DESC LIMIT 30`,[a.shop])).rows;
  return {note:rows.map(r=>[r.order_no,r.order_status,r.process_status].join(' · ')).join('\n')||'배정된 주문 없음'};
 }
 const pay=new URL('/api/gpay/customer-agents/internal/agency-operator',process.env.GPAY_API_BASE_URL||process.env.GPAY_SERVER_URL||'https://port-0-guppy-pay-api-mss6kcqn688f1333.sel3.cloudtype.app');
 const secret=process.env.GPAY_TRUSTED_CALLER_KEY?.trim();
 check(secret?.length>=32&&pay.protocol==='https:','사업자 연결 확인 필요',503);
 pay.searchParams.set('agency_id',String(BigInt(a.shop.slice(2))));
 if(k==='balance')pay.searchParams.set('with_balance','1');
 const resp=await fetch(pay,{headers:{'x-gpay-trusted-caller':secret},signal:AbortSignal.timeout(4500),redirect:'error'});
 const agent=resp.ok&&await resp.json();
 check(agent?.operator_member_id===a.holder&&agent.agency_id===pay.searchParams.get('agency_id'),'샵 운영자 확인 필요',409);
 if(k==='balance'){
  check(/^\d+$/.test(String(agent.shop_balance)),'샵 지갑 연결 확인 필요',503);
  return {note:'샵 활성 잔액 · '+BigInt(agent.shop_balance).toLocaleString('ko-KR')+' G'};
 }
 const url=new URL('/api/life/internal/shop-rooms',process.env.GM_MESSAGE_FCM_BRIDGE_URL);
 const access=process.env.GM_MESSAGE_FCM_BRIDGE_TOKEN?.trim();
 check(url.protocol==='https:'&&access);
 const r=await fetch(url,{method:'POST',headers:{'Content-Type':'application/json',Authorization:'Bearer '+access},
  body:JSON.stringify({agency:agent.agency_id,operator:d.who}),signal:AbortSignal.timeout(4500),redirect:'error'});
 check(r.ok,'상담 연결 확인 필요',503);
 const {rooms}=await r.json();
 return {note:rooms.map(x=>x.customer+' · '+x.time).join('\n')||'샵 상담방 없음'};
}
module.exports=async function(req,res){
 res.set('Cache-Control','no-store');
 let db;
 try{
  check(req.get('host')==='biz.glomart.kr'&&req.get('origin')==='https://biz.glomart.kr'&&req.is('application/json'));
  const pool=req.app.locals.pool,b=req.body||{},k=b.action,old=read(req,'__Host-gmd_browser'),sid=read(req,'__Host-gmbiz');
  const browser=old&&/^[a-f0-9]{64}$/.test(old)?old:random();
  let cred;
  if(k==='adopt'){
   const token=read(req,'__Host-gmd_session');
   check(token&&old,'발주 실행센터에 먼저 로그인하세요.',401);
   const active=await one(pool,`SELECT s.member_id,m.password_hash FROM gm_dispatch_session s JOIN gm_dispatch_grant g USING(member_id)
    JOIN gm_member m USING(member_id) WHERE s.digest=$1 AND s.browser_hash=$2 AND g.enabled AND s.grant_version=g.changed_at`,[hash(token),hash(browser)]);
   check(active?.password_hash,'발주 실행센터에 먼저 로그인하세요.',401);
   cred=active.password_hash;b.user=active.member_id;
  }
  check(typeof k==='string'&&(!b.shop||typeof b.shop==='string'));
  if(k==='login'){
   check(typeof b.user==='string'&&b.user.length<=64);
   cred=(await one(pool,'SELECT password_hash FROM gm_member WHERE member_id=$1',[b.user]))?.password_hash;
   await password(req,b.user,b.password,cred);
  }
  db=await pool.connect();await db.query('BEGIN');
  await db.query("SET LOCAL lock_timeout='3s'");
  let data;
  if(k==='login'||k==='adopt'){
   check(await one(db,'SELECT 1 FROM gm_member WHERE member_id=$1 AND password_hash=$2 FOR SHARE',[b.user,cred]));
   check((await scopes(db,b.user)).length||await one(db,'SELECT 1 FROM gm_dispatch_grant WHERE member_id=$1 AND enabled',[b.user]),'사업자 또는 지정 관리자만 가능합니다.');
   const t=await register(db,b.user,hash(browser),/Android|Mobile/i.test(req.get('user-agent')||'')?'모바일':'PC');
   if(k==='adopt')check(await one(db,'SELECT 1 FROM gm_dispatch_session WHERE digest=$1 AND member_id=$2 AND browser_hash=$3 FOR SHARE',[hash(read(req,'__Host-gmd_session')),b.user,hash(browser)]));
   const jwt=random();
   await db.query('UPDATE gm_biz_device SET digest=$2,credential=$3,seen=now() WHERE id=$1',[t.id,hash(jwt),hash(cred)]);
   await audit(db,{who:b.user,id:t.id},'login',t.id);
   await db.query('COMMIT');
   res.cookie('__Host-gmd_browser',browser,options);res.cookie('__Host-gmbiz',jwt,options);
   return res.json({ok:true});
  }
  check(old&&sid,'로그인이 필요합니다.',401);
  const d=await actor(db,hash(sid),hash(browser),k!=='view');
  const strong=['allow','transfer','resumeAll','resumeShop','grant','dispatch'].includes(k);
  if(strong)await password(req,d.who,b.password,d.password_hash);
  if(k==='transfer'&&!d.master){
   const session=read(req,'__Host-gmd_session');
   check(session&&await one(db,'SELECT 1 FROM gm_dispatch_session WHERE digest=$1 AND browser_hash=$2 AND member_id=$3 FOR SHARE',[hash(session),hash(browser),d.who]),'등록된 발주 PC에서 로그인하세요.');
  }
  if(k==='logout'){
   await db.query('UPDATE gm_biz_device SET digest=NULL,credential=NULL WHERE id=$1',[d.id]);res.clearCookie('__Host-gmbiz',{...options,maxAge:undefined});data={ok:true};
  }else if(['balance','orders','chat','dispatch'].includes(k)){
   data=await work(db,d,b,strong);
  }else{
   if(k!=='view')await change(db,d,b,strong);
   data=await view(db,await actor(db,hash(sid),hash(browser)));
  }
  await db.query('COMMIT');res.json(data);
 }catch(e){
  if(db)await db.query('ROLLBACK').catch(()=>{});
  if(!e.status)console.error('[biz-control]',e.code||'internal');
  res.status(e.status||503).json({error:e.status?e.message:'기기 관리 연결을 확인하세요.'});
 }finally{db?.release();}
};
