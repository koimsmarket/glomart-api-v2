'use strict';
// Isolated worker only. Never load in the HQ web process or in an order profile.
// The supplied driver must create a fresh browser context for every attempt.
// No generic navigation, arbitrary script, payment or purchase messages from HQ.
const crypto=require('node:crypto');
function open(d,key){
 const {wrapped,iv,cipher}=d.envelope;
 const aes=crypto.privateDecrypt({key,oaepHash:'sha256',padding:crypto.constants.RSA_PKCS1_OAEP_PADDING},Buffer.from(wrapped,'base64'));
 const data=Buffer.from(cipher,'base64');
 try{
  const dec=crypto.createDecipheriv('aes-256-gcm',aes,Buffer.from(iv,'base64'));
  dec.setAuthTag(data.subarray(-16));
  dec.setAAD(Buffer.from(JSON.stringify(['cancel-only',d.shop,d.owner_id,String(d.profile_id)])));
  const clear=Buffer.concat([dec.update(data.subarray(0,-16)),dec.final()]);
  try{
   const pair=JSON.parse(clear.toString());
   if(!Array.isArray(pair)||pair.length!==2||pair[0]!==d.login||typeof pair[1]!=='string'||!pair[1])throw Error('identity');
   return pair;
  }finally{clear.fill(0);}
 }finally{aes.fill(0);}
}
const scope=` FROM gm_cancel_delegation d
 JOIN gm_dispatch_profile p ON p.id=d.profile_id AND p.enabled AND p.mall='CPKR' AND p.member_id=d.owner_id AND p.shop=d.shop
 JOIN gm_dispatch_grant g ON g.member_id=d.owner_id AND g.shop=d.shop AND g.enabled AND g.changed_at=d.grant_version
 WHERE d.revision=$1 AND (d.shop='AG000001' AND d.owner_id='derzon' OR
 (g.kind='BUSINESS' AND (SELECT array_agg(t.seller_id::text) FROM gm_shop_seller_terms t
 WHERE t.shop=d.shop AND t.effective_at=(SELECT max(effective_at) FROM gm_shop_seller_terms WHERE shop=d.shop AND effective_at<=now())
 AND t.seller_kind='business')=ARRAY[d.owner_id]))`;
const eligible=`SELECT j.id,j.vendor_no FROM gm_dispatch_job j JOIN gm_order o ON o.order_no=j.order_no
 JOIN gm_auto_order_work w ON w.work_id=j.work_id AND w.work_type='ORDER'
 JOIN gm_auto_order a ON a.auto_order_no=w.auto_order_no AND a.order_no=o.order_no
 WHERE j.id=$2 AND j.state='DONE' AND j.mall='CPKR' AND j.vendor_no ~ '^[1-9][0-9]{8,24}$'
 AND a.mall_code='CPKR' AND a.mall_order_no=j.vendor_no AND a.order_status='ORDERED' AND a.process_status='COMPLETED'
 AND a.cancel_status='NONE' AND a.return_status='NONE' AND a.exchange_status='NONE'
 AND o.seller_status='PREPARING' AND upper(o.order_status) IN ('ORDERED','PAID','PAYMENT_COMPLETED')
 AND EXISTS(SELECT FROM gm_order_item i WHERE i.order_no=o.order_no AND i.mall_code='CPKR')
 AND NOT EXISTS(SELECT FROM gm_order_item i WHERE i.order_no=o.order_no AND (i.mall_code IS DISTINCT FROM 'CPKR'
 OR coalesce(to_jsonb(i)->>'shipping_completed_at','')<>'' OR upper(coalesce(to_jsonb(i)->>'item_order_status','')) ~ 'CANCEL|RETURN|EXCHANGE|DELIVER|SHIPPED|COMPLETE'))
 AND o.customer_status='CANCEL_REQUESTED' AND lower(o.shipping_status)='pending'
 AND o.payment_status IN ('paid','PAID') AND o.refund_completed_at IS NULL AND coalesce(o.refund_amount,0)=0
 AND o.purchase_confirmed_at IS NULL AND coalesce(o.purchase_confirmed_yn,'N')='N'
 AND (to_jsonb(o)->>'shipping_started_at') IS NULL AND (to_jsonb(o)->>'delivered_at') IS NULL
 AND NOT EXISTS(SELECT FROM gm_order_item i WHERE i.order_no=o.order_no AND
 (coalesce(to_jsonb(i)->>'tracking_number','')<>'' OR (to_jsonb(i)->>'shipping_started_at') IS NOT NULL
 OR upper(coalesce(to_jsonb(i)->>'item_shipping_status','')) NOT IN ('','PENDING','PREPARING','READY','NOT_SHIPPED')))
 AND NOT EXISTS(SELECT FROM gm_auto_order z WHERE z.order_no=o.order_no AND z.auto_order_no<>a.auto_order_no)
 AND NOT EXISTS(SELECT FROM gm_cancel_attempt t WHERE t.job_id=j.id)
 AND EXISTS(SELECT 1 ${scope} AND d.state='ACTIVE' AND d.profile_id=j.profile_id AND d.owner_id=j.member_id AND d.shop=j.shop
 AND NOT EXISTS(SELECT FROM gm_dispatch_presence h WHERE h.profile_id=d.profile_id AND h.seen>now()-interval '90 seconds' AND h.grant_version=d.grant_version))`;
async function stop(db,d){
 // Record an alert even if the owner revoked concurrently. Never stop a newer grant.
 await db.query(`WITH stopped AS (UPDATE gm_cancel_delegation SET state='STOPPED',envelope=NULL WHERE revision=$1)
 INSERT INTO gm_cancel_incident(revision,owner_id) VALUES($1,$2) ON CONFLICT DO NOTHING`,[d.revision,d.owner_id]);
}
function bounded(task,signal){
 return new Promise((resolve,reject)=>{
  const abort=()=>reject(Error('interrupted'));
  if(signal.aborted)return abort();
  signal.addEventListener('abort',abort,{once:true});
  Promise.resolve(task).then(resolve,reject).finally(()=>signal.removeEventListener('abort',abort));
 });
}
async function run(db,key,driver,revision,job=null){
 const d=(await db.query('SELECT d.*,p.login'+scope+' AND d.state=$2',[revision,job===null?'PENDING':'ACTIVE'])).rows[0];
 if(!d)return 'DENIED';
 const target=job===null?null:(await db.query(eligible,[revision,job])).rows[0];
 if(job!==null&&!target)return 'DENIED';
 const ac=new AbortController(),signal=ac.signal;
 let incident,session,sent=false;
 function interrupt(){
  if(signal.aborted)return;
  ac.abort();
  incident=stop(db,d).catch(()=>false);
 }
 const timeout=setTimeout(interrupt,90000);
 const watch=setInterval(async()=>{
  if(signal.aborted)return;
  try{if(!(await db.query('SELECT 1'+scope+' AND d.state IN (\'PENDING\',\'ACTIVE\')',[revision])).rows.length)interrupt();}
  catch{interrupt();}
 },1000);
 let state='STOPPED';
 try{
  session=await driver.createIsolated({interrupt,signal});
  signal.throwIfAborted();
  const [id,pw]=open(d,key);
  const proof=await bounded(session.authenticate(id,pw,signal),signal);
  signal.throwIfAborted();
  if(proof?.login!==id||proof.oneTouchOff!==true)throw Error('unverified');
  if(!target){
   const ready=await db.query(`UPDATE gm_cancel_delegation SET state='ACTIVE' WHERE revision=$1 AND state='PENDING' RETURNING profile_id`,[revision]);
   state=ready.rows.length?'ACTIVE':'DENIED';
  }else{
   const result=await bounded(session.inspectCancellation(target.vendor_no,signal),signal);
   signal.throwIfAborted();
   if(result?.order!==target.vendor_no||result.fullOrderCancelable!==true)throw Error('mismatch');
   // Commit the uncertain state BEFORE the one external request. Never retry an unknown outcome.
   const claim=await db.query(`INSERT INTO gm_cancel_attempt(job_id,revision,state)
    SELECT id,$1,'VERIFY' FROM (${eligible}) c WHERE vendor_no=$3 ON CONFLICT DO NOTHING RETURNING job_id`,[revision,job,target.vendor_no]);
   signal.throwIfAborted();
   if(!claim.rows.length)state='DENIED';
   else{
    sent=true;
    const ack=await bounded(session.submitCancellation(target.vendor_no,signal),signal);
    signal.throwIfAborted();
    if(ack?.order!==target.vendor_no||ack.accepted!==true)throw Error('unknown');
    await db.query("UPDATE gm_cancel_attempt SET state='SUBMITTED' WHERE job_id=$1 AND revision=$2",[job,revision]);
    state='SUBMITTED';
   }
  }
 }catch{interrupt();}
 finally{
  clearTimeout(timeout);clearInterval(watch);
  if(session){
   try{const limit=AbortSignal.timeout(3000);await bounded(session.logout(limit),limit);}catch{interrupt();}
   try{await session.destroy();}catch{interrupt();}
  }
  if(incident&&await incident===false)throw Error('owner alert storage unavailable');
 }
 return signal.aborted?(sent?'VERIFY':'STOPPED'):state;
}
// Installed before any navigation. Browser-level network isolation is required too.
const blockInput=require('./extension/cancel-input.js');
// One isolated process per active worker. A session-level advisory lock
// serializes verification and cancellation for the same shop profile.
async function tick(pool,key,driver){
 const db=await pool.connect();
 try{
  const candidates=(await db.query(`SELECT revision,profile_id,state FROM gm_cancel_delegation
   WHERE state IN ('PENDING','ACTIVE') ORDER BY state DESC,profile_id`)).rows;
  for(const d of candidates){
   const args=['cancel:'+d.profile_id];
   if(!(await db.query('SELECT pg_try_advisory_lock(hashtext($1)) AS ok',args)).rows[0].ok)continue;
   try{
    if(d.state==='PENDING')await run(db,key,driver,d.revision);
    else{
     const jobs=await db.query(`SELECT j.id FROM gm_dispatch_job j JOIN gm_order o ON o.order_no=j.order_no
      WHERE j.profile_id=$1 AND j.state='DONE' AND o.customer_status='CANCEL_REQUESTED'
      AND NOT EXISTS(SELECT FROM gm_cancel_attempt WHERE job_id=j.id) ORDER BY j.id`,[d.profile_id]);
     for(const j of jobs.rows)await run(db,key,driver,d.revision,j.id);
    }
   }finally{await db.query('SELECT pg_advisory_unlock(hashtext($1))',args);}
  }
 }finally{db.release(true);}
}
module.exports={run,blockInput,tick};
