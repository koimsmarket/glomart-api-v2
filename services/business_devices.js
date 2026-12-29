'use strict';
const {randomBytes,createHash}=require('node:crypto');
const random=()=>randomBytes(32).toString('hex');
const hash=v=>createHash('sha256').update(v).digest('hex');
const rights={chat:'G-Talk 샵 상담 목록',balance:'G-PAY 샵 잔액',orders:'주문·배송 조회',dispatch:'자동발주 중지·재개'};
function check(ok,msg='권한이 없습니다.',status=403){if(!ok)throw Object.assign(Error(msg),{status});}
const one=async(db,q,args)=>(await db.query(q,args)).rows[0];
const ownerSql=`SELECT g.shop,g.member_id FROM gm_dispatch_grant g WHERE g.enabled AND
 ((g.shop='AG000001' AND g.member_id='derzon') OR (g.kind='BUSINESS' AND
 (SELECT count(*)=1 AND bool_and(z.seller_kind='business' AND z.seller_id=g.member_id) FROM (SELECT seller_id,seller_kind FROM gm_shop_seller_terms WHERE shop=g.shop AND effective_at<=now() ORDER BY effective_at DESC FETCH FIRST 1 ROW WITH TIES) z)))`;
async function register(db,user,browser,label){
 await db.query('INSERT INTO gm_biz_account(member_id) VALUES($1) ON CONFLICT DO NOTHING',[user]);
 const acct=await one(db,'SELECT * FROM gm_biz_account WHERE member_id=$1 FOR UPDATE',[user]);
 const prev=await one(db,'SELECT * FROM gm_biz_device WHERE member_id=$1 AND browser_hash=$2',[user,browser]);
 check(!prev?.blocked&&(!acct.paused||prev?.id===acct.master),'마스터 기기에서 재사용 승인 후 로그인하세요.');
 if(prev){await db.query('UPDATE gm_biz_device SET seen=now() WHERE id=$1',[prev.id]);return prev;}
 const id=random().slice(0,32);
 await db.query('UPDATE gm_biz_account SET rev=rev+1 WHERE member_id=$1',[user]);
 return one(db,'INSERT INTO gm_biz_device(id,member_id,browser_hash,label) VALUES($1,$2,$3,$4) RETURNING *',[id,user,browser,label]);
}
async function actor(db,sid,browser,write=false){
 const d=await one(db,`SELECT d.id,d.member_id AS who,d.label,d.browser_hash,a.master,a.paused,a.rev,m.password_hash
 FROM gm_biz_device d JOIN gm_biz_account a USING(member_id) JOIN gm_member m USING(member_id)
 WHERE d.digest=$1 AND d.browser_hash=$2 AND NOT d.blocked AND (NOT a.paused OR a.master=d.id)
 AND d.credential IS NOT NULL `+(write?' FOR UPDATE OF a':' FOR SHARE OF a'),[sid,browser]);
 check(d&&d.password_hash,'다시 로그인하세요.',401);
 const current=await one(db,'SELECT credential,digest,blocked FROM gm_biz_device WHERE id=$1',[d.id]);
 check(!current.blocked&&current.digest===sid&&current.credential===hash(d.password_hash),'다시 로그인하세요.',401);
 await db.query("UPDATE gm_biz_device SET seen=now() WHERE id=$1 AND seen<now()-interval '30 seconds'",[d.id]);
 return d;
}
async function scopes(db,who){
 return (await db.query(`WITH owners AS (${ownerSql}) SELECT o.shop,o.member_id AS holder,o.member_id=$1 AS owner,
 coalesce(s.paused,false) AS paused,coalesce(s.dispatch_paused,false) AS stopped,m.permissions
 FROM owners o LEFT JOIN gm_biz_shop s ON s.shop=o.shop AND s.owner_id=o.member_id
 LEFT JOIN gm_biz_manager m ON m.shop=s.shop AND m.owner_id=o.member_id AND m.member_id=$1
 WHERE o.member_id=$1 OR m.member_id=$1`,[who])).rows;
}
async function view(db,d){
 const master=d.id===d.master;
 const v={user:d.who,id:d.id,label:d.label,master,rev:d.rev,paused:d.paused,rights,shops:[]};
 if(!d.master)v.canPair=!!await one(db,`SELECT 1 FROM gm_dispatch_profile p JOIN gm_dispatch_session s USING(browser_hash,member_id)
 JOIN gm_dispatch_grant g ON g.member_id=s.member_id AND g.enabled AND g.changed_at=s.grant_version AND g.shop=p.shop WHERE p.enabled AND p.member_id=$1 AND p.browser_hash=$2`,[d.who,d.browser_hash]);
 if(master||v.canPair)v.devices=(await db.query(`SELECT d.id,d.label,d.blocked,d.seen,
 d.digest IS NOT NULL AS connected,d.digest IS NOT NULL OR s.digest IS NOT NULL OR EXISTS(SELECT 1 FROM gm_shop_translator t WHERE t.digest=d.translator) AS signed,p.pc FROM gm_biz_device d
 LEFT JOIN gm_dispatch_session s USING(member_id,browser_hash)
 LEFT JOIN gm_dispatch_profile p ON p.browser_hash=d.browser_hash AND p.member_id=d.member_id AND p.enabled
 WHERE d.member_id=$1 ORDER BY d.id=$2 DESC,d.seen DESC`,[d.who,d.id])).rows;
 if(master)v.history=(await db.query('SELECT action,target,at FROM gm_biz_security_log WHERE member_id=$1 ORDER BY seq DESC LIMIT 10',[d.who])).rows;
 for(const a of await scopes(db,d.who)){
  const shop={shop:a.shop,owner:a.owner,paused:a.paused,stopped:a.stopped,rights:a.paused?[]:a.owner?Object.keys(rights):a.permissions};
  if(a.owner&&master)shop.managers=(await db.query('SELECT member_id AS "user",permissions AS rights FROM gm_biz_manager WHERE shop=$1 AND owner_id=$2',[a.shop,d.who])).rows;
  v.shops.push(shop);
 }
 return v;
}
async function revoke(db,user,target){
 const off=(await db.query(`UPDATE gm_biz_device SET digest=NULL,credential=NULL WHERE member_id=$1 AND id=$2 RETURNING browser_hash`,[user,target])).rows;
 for(const row of off){
  await db.query('DELETE FROM gm_shop_translator WHERE digest=(SELECT translator FROM gm_biz_device WHERE id=$1)',[target]);
  await db.query('DELETE FROM gm_dispatch_session WHERE member_id=$1 AND browser_hash=$2',[user,row.browser_hash]);
  await db.query('DELETE FROM gm_dispatch_presence WHERE profile_id IN (SELECT id FROM gm_dispatch_profile WHERE member_id=$1 AND browser_hash=$2)',[user,row.browser_hash]);
 }
}
async function change(db,d,b,strong){
 const user=d.who,act=b.action,initial=!d.master&&act==='transfer';
 check(initial||d.master===d.id,'마스터에서만 변경할 수 있습니다.');
 check(String(d.rev)===String(b.rev),'기기 목록이 변경됐습니다. 다시 조회하세요.',409);
 if(!['block','stopAll','revoke','stopShop'].includes(act))check(strong,'본인 재인증이 필요합니다.');
 let target=b.target||b.shop||user;
 check(typeof target==='string'&&target.length<=100);
 if(['block','allow','transfer'].includes(act)){
  const t=await one(db,'SELECT * FROM gm_biz_device WHERE member_id=$1 AND id=$2 FOR UPDATE',[user,target]);
  check(t&&(initial||d.id!==t.id));
  if(act==='transfer'){
   if(initial)check((await view(db,d)).canPair,'등록된 발주 PC에서 지정하세요.');
   check(!t.blocked&&!d.paused&&t.digest&&t.credential===hash(d.password_hash),'기기 관리에 로그인한 기기를 선택하세요.');
   await db.query('UPDATE gm_biz_account SET master=$2 WHERE member_id=$1',[user,target]);
  }else{
   check(t.blocked===(act==='allow'));
   await db.query('UPDATE gm_biz_device SET blocked=$2 WHERE id=$1',[target,act==='block']);
   await revoke(db,user,target);
  }
 }else if(act==='stopAll'||act==='resumeAll'){
  check(d.paused===(act==='resumeAll'));
  await db.query('UPDATE gm_biz_account SET paused=$2 WHERE member_id=$1',[user,act==='stopAll']);
  if(act==='stopAll'){
   await db.query('DELETE FROM gm_shop_translator w USING gm_shop_translation g WHERE g.shop=w.shop AND g.member_id=$1 AND w.digest IS DISTINCT FROM (SELECT translator FROM gm_biz_device WHERE id=$2)',[user,d.id]);
   for(const t of (await db.query('SELECT id FROM gm_biz_device WHERE member_id=$1 AND id<>$2',[user,d.id])).rows)await revoke(db,user,t.id);
   await db.query('DELETE FROM gm_dispatch_session WHERE member_id=$1 AND browser_hash<>$2',[user,d.browser_hash]);
  }
 }else{
  const a=(await scopes(db,user)).find(x=>x.shop===b.shop&&x.owner);check(a);
  await db.query(`INSERT INTO gm_biz_shop(shop,owner_id) VALUES($1,$2) ON CONFLICT(shop) DO UPDATE
   SET owner_id=excluded.owner_id,paused=false,dispatch_paused=false WHERE gm_biz_shop.owner_id<>excluded.owner_id`,[b.shop,user]);
  if(['stopShop','resumeShop'].includes(act)){
   await db.query('UPDATE gm_biz_shop SET paused=$2 WHERE shop=$1',[b.shop,act==='stopShop']);
   if(act==='stopShop')await clearPresence(db,b.shop);
  }else if(act==='grant'){
   check(!a.paused&&target!==user&&Array.isArray(b.rights)&&b.rights.length>0&&b.rights.length<=Object.keys(rights).length&&b.rights.every(k=>typeof k==='string'&&Object.hasOwn(rights,k)));
   check(await one(db,'SELECT 1 FROM gm_member WHERE member_id=$1 AND password_hash IS NOT NULL',[target]),'등록된 다른 회원을 선택하세요.',400);
   await db.query(`INSERT INTO gm_biz_manager(shop,owner_id,member_id,permissions) VALUES($1,$2,$3,$4)
    ON CONFLICT(shop,member_id) DO UPDATE SET owner_id=excluded.owner_id,permissions=excluded.permissions`,[b.shop,user,target,[...new Set(b.rights)]]);
  }else check(act==='revoke'&&(await db.query('DELETE FROM gm_biz_manager WHERE shop=$1 AND owner_id=$2 AND member_id=$3',[b.shop,user,target])).rowCount===1);
 }
 await db.query('UPDATE gm_biz_account SET rev=rev+1 WHERE member_id=$1',[user]);
 await audit(db,d,act,target,{shop:b.shop,permissions:act==='grant'?b.rights:undefined});
}
const clearPresence=(db,shop)=>db.query('DELETE FROM gm_dispatch_presence WHERE profile_id IN (SELECT id FROM gm_dispatch_profile WHERE shop=$1)',[shop]);
function audit(db,d,act,target,extra={}){return db.query('INSERT INTO gm_biz_security_log(member_id,device_id,action,target,meta) VALUES($1,$2,$3,$4,$5)',[d.who,d.id,act,target,JSON.stringify(extra)]);}
module.exports={register,actor,view,change,check,hash,random,one,scopes,audit,clearPresence};
