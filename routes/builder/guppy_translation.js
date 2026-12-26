'use strict';
const router=require('express').Router();
const schema=require('fs').readFileSync(require.resolve('../../migrations/171_guppy_translation.sql'),'utf8');
const engines=['offline','online','advanced'];
const admin='/api/gm/builder/guppy-translation';
let ready;
function rowsFor(input){
 if(!input||Object.keys(input).length!==3)return null;
 const rows=[];
 for(const engine of engines){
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

