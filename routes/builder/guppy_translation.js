'use strict';
const router=require('express').Router();
const schema=require('fs').readFileSync(require.resolve('../../migrations/171_guppy_translation.sql'),'utf8');
const engines=['offline','online','advanced'];
const admin='/api/gm/builder/guppy-translation';
let ready;
function rowsFor(input,partial=false){
 if(!input||typeof input!=='object'||Array.isArray(input))return null;
 const keys=Object.keys(input);
 if(!keys.length||keys.some(k=>!engines.includes(k))||(!partial&&keys.length!==engines.length))return null;
 const rows=[];
 for(const engine of engines){
  if(!keys.includes(engine))continue;
  const p=input[engine];
  if(!p||!['INHERIT','FREE','OFF','CONDITION'].includes(p.mode))return null;
  const limits=[p.minutes_limit??null,p.tokens_limit??null];
  if(limits.some(x=>x!==null&&(!Number.isSafeInteger(x)||x<1||x>2147483647))||
    (p.mode==='CONDITION')!==limits.some(x=>x!==null))return null;
  if(p.mode!=='INHERIT')rows.push([engine,p.mode,...limits]);
 }
 return rows;
}
async function read(db,id){
 const {rows}=await db.query('SELECT engine,mode,minutes_limit,tokens_limit FROM gm_guppy_translation_policy WHERE member_id=$1',[id]);
 return Object.fromEntries(rows.map(r=>[r.engine,r]));
}
async function listMembers(db,query,res){
 const prefix=String(query.prefix||'').trim(),size=Number(query.size??100),page=Number(query.page??1);
 if(prefix.length>128||!Number.isInteger(size)||size<100||size>1000||size%100||
    !Number.isInteger(page)||page<1||page>10000000)return res.sendStatus(400);
 // Prefix is literal, including underscores and percent signs in IDs.
 const result=await db.query(`WITH matched AS (
   SELECT member_id FROM gm_member
   WHERE left(lower(member_id),length(lower($1::text)))=lower($1::text)
 ), batch AS (
   SELECT member_id FROM matched ORDER BY lower(member_id),member_id LIMIT $2 OFFSET $3
 )
 SELECT (SELECT count(*)::int FROM matched) AS total,b.member_id,
   coalesce(nullif(trim(m.member_name),''),nullif(trim(m.member_name_en),'')) AS member_name,
   substring(m.cafe24_raw_json->>'회원 가입일' from '^[0-9]{4}-[0-9]{2}-[0-9]{2}') AS cafe_date,
   to_char(m.created_at,'YYYY-MM-DD') AS registered_date,
   (SELECT json_object_agg(engine,json_build_object('mode',mode,'minutes_limit',minutes_limit,'tokens_limit',tokens_limit))
    FROM gm_guppy_translation_policy p WHERE p.member_id=b.member_id) AS policy
 FROM (SELECT 1) seed LEFT JOIN batch b ON true LEFT JOIN gm_member m ON m.member_id=b.member_id
 ORDER BY lower(b.member_id),b.member_id`,
 [prefix,size,(page-1)*size]);
 const items=result.rows.filter(r=>r.member_id!=null).map(r=>({
  member_id:r.member_id,member_name:r.member_name,registered_date:r.cafe_date||r.registered_date,
  date_source:r.cafe_date?'cafe24':'server',policy:r.policy||{}
 }));
 return res.json({ok:true,page,size,total:result.rows[0].total,items});
}
async function batchUpdate(db,body,res){
 const {member_ids:ids,engine,setting}=body;
 if(!Array.isArray(ids)||!ids.length||ids.length>1000||new Set(ids).size!==ids.length||
    ids.some(id=>typeof id!=='string'||!id.trim()||id.length>128))return res.sendStatus(400);
 const legacy=body.changes===undefined;
 if(!legacy&&(engine!==undefined||setting!==undefined))return res.sendStatus(400);
 const changes=legacy?{[engine]:setting}:body.changes;
 const rows=rowsFor(changes,true);
 if(!rows)return res.sendStatus(400);
 const client=await db.connect();
 try{
  await client.query('BEGIN');
  const locked=await client.query('SELECT member_id FROM gm_member WHERE member_id=ANY($1::text[]) ORDER BY member_id FOR UPDATE',[ids]);
  if(locked.rows.length!==ids.length){await client.query('ROLLBACK');return res.sendStatus(409);}
  for(const engine of Object.keys(changes)){
   const row=rows.find(r=>r[0]===engine);
   if(!row)await client.query('DELETE FROM gm_guppy_translation_policy WHERE member_id=ANY($1::text[]) AND engine=$2',[ids,engine]);
   else await client.query(`INSERT INTO gm_guppy_translation_policy(member_id,engine,mode,minutes_limit,tokens_limit)
   SELECT id,$2,$3,$4,$5 FROM unnest($1::text[]) AS u(id)
   ON CONFLICT(member_id,engine) DO UPDATE SET mode=excluded.mode,minutes_limit=excluded.minutes_limit,
   tokens_limit=excluded.tokens_limit,updated_at=now()`,[ids,...row]);
  }
  await client.query('COMMIT');
  return res.json({ok:true,count:ids.length,...(legacy?{engine,mode:setting.mode}:{engines:Object.keys(changes)})});
 }catch(e){await client.query('ROLLBACK');throw e;}
 finally{client.release();}
}
async function handle(req,res,member){
 res.set('Cache-Control','no-store');
 const db=req.app.locals.pool;
 let id=String(req.body?.member_id||req.query.member_id||'').trim();
 if(member){
  const match=/^Bearer (life_[a-zA-Z0-9_-]{12,256})$/.exec(req.get('authorization')||'');
  if(!match)return res.sendStatus(401);
  const r=await fetch('https://port-0-glomart-life-api-mss6kcqn688f1333.sel3.cloudtype.app/api/life/membership/status',{
   headers:{'X-GM-Life-Token':match[1]},redirect:'error',signal:AbortSignal.timeout(4000)
  });
  const j=r.ok&&await r.json();
  if(!j||j.ok!==true||!j.member_id||(id&&j.member_id!==id))return res.sendStatus(403);
  id=j.member_id;
 }
 if(!member&&(req.query.list==='1'||req.body?.member_ids!==undefined)){
  if(!ready)ready=db.query(schema).catch(e=>{ready=null;throw e;});
  return req.method==='POST'?batchUpdate(db,req.body||{},res):listMembers(db,req.query,res);
 }
 if(!id||id.length>128)return res.sendStatus(400);
 const save=!member&&req.method==='POST';
 const rows=save&&rowsFor(req.body?.policy);
 if(save&&!rows)return res.sendStatus(400);
 if(!ready)ready=db.query(schema).catch(e=>{ready=null;throw e;});
 await ready;
 const client=await db.connect();
 try{
  if(save)await client.query('BEGIN');
  const found=await client.query('SELECT member_id FROM gm_member WHERE member_id=$1'+(save?' FOR UPDATE':''),[id]);
  if(!found.rows.length){
   if(save)await client.query('ROLLBACK');
   return res.sendStatus(404);
  }
  if(save){
   await client.query('DELETE FROM gm_guppy_translation_policy WHERE member_id=$1',[id]);
   for(const row of rows)await client.query('INSERT INTO gm_guppy_translation_policy(member_id,engine,mode,minutes_limit,tokens_limit) VALUES ($1,$2,$3,$4,$5)',[id,...row]);
  }
  const policy=await read(client,id);
  if(save)await client.query('COMMIT');
  if(!member)return res.json({ok:true,member_id:id,policy});
  // Omitted keys inherit the current global policy. No paid engine or unmetered conditional access.
  const overrides={};
  if(policy.online)overrides.google=policy.online.mode==='FREE';
  if(policy.offline)overrides.android=policy.offline.mode==='FREE';
  return res.json({ok:true,member_id:id,overrides});
 }catch(e){if(save)await client.query('ROLLBACK');throw e;}
 finally{client.release();}
}
const run=member=>(req,res)=>handle(req,res,member).catch(e=>{
 console.error('[guppy-policy]',e.code||e.name);res.sendStatus(503);
});
router.get(admin,run(false));
router.post(admin,run(false));
router.post('/api/gm/guppy-translation/me',run(true));
module.exports=router;

