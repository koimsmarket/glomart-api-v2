'use strict';
const clients=new Set();
function subscribe(res,member,valid,probe=false){
 res.set({'Content-Type':'application/x-ndjson','Cache-Control':'no-store, no-transform','X-Accel-Buffering':'no'});
 const send=kind=>{if(!res.destroyed&&!res.writableEnded&&!res.write(JSON.stringify({kind})+'\n'))res.end();};
 // A slow authorization query must not let a later event overtake this one.
 let tail=Promise.resolve(),queued=0;
 const entry={member,probe,notify(kind){
  if(++queued>100){res.end();return;}
  tail=tail.then(async()=>{
   if(res.destroyed||res.writableEnded)return;
   if(await valid())send(kind);else res.end();
  }).catch(()=>res.end()).finally(()=>{queued--;});
  return tail;
 }};
 clients.add(entry);
 const heartbeat=setInterval(()=>send('ping'),20000);
 const expiry=setTimeout(()=>res.end(),300000);
 res.once('close',()=>{clients.delete(entry);clearInterval(heartbeat);clearTimeout(expiry);});
 send('ready');
}
async function deliver(pool,payload,wake){
 // Test packets are restricted to opted-in screens and never reach the scheduler.
 if(/^probe:(paid|assign|cancel):[a-f0-9]{8}$/.test(payload)){
  for(const c of clients)if(c.probe)void c.notify(payload);
  return;
 }
 const m=/^(paid|cancel|assign|attention):(.+)$/.exec(payload);
 if(!m)return;
 const [,kind,id]=m;
 if(kind==='paid')wake();
 for(const c of clients)if(c.member===null)void c.notify(kind);
 if(kind==='paid'||!Array.from(clients).some(c=>c.member))return;
 const {rows}=await pool.query(`SELECT DISTINCT coalesce(j.member_id,d.member_id) member_id,
 coalesce(j.shop,d.shop) shop FROM gm_auto_order_work w JOIN gm_auto_order a USING(auto_order_no)
 LEFT JOIN gm_dispatch_assignment d ON d.work_id=w.work_id
 LEFT JOIN gm_dispatch_job j ON j.work_id=w.work_id AND j.state<>'RELEASED'
 WHERE w.work_type='ORDER' AND ${kind!=='cancel'?'w.work_id=$1':'a.order_no=$1'}`,[id]);
 for(const c of clients)if(c.member&&rows.some(r=>r.member_id===c.member.id&&r.shop===c.member.shop))void c.notify(kind);
}
async function listen(pool,wake){
 let db,closed=false;
 const retry=()=>{
  if(closed)return;
  closed=true;
  db?.release(true);
  console.warn('[dispatch] live disconnected; polling continues');
  setTimeout(()=>listen(pool,wake),5000).unref();
 };
 try{
  db=await pool.connect();
  db.once('error',retry);db.once('end',retry);
  let ordered=Promise.resolve();
  db.on('notification',n=>{
   if(n.channel==='gm_dispatch_live')ordered=ordered.then(()=>deliver(pool,n.payload,wake)).catch(()=>console.warn('[dispatch] live lookup failed'));
  });
  await db.query('LISTEN gm_dispatch_live');
  wake();
  for(const c of clients)void c.notify('sync');
 }catch{retry();}
}
function connections(){return [...new Set([...clients].map(c=>c.member?.digest).filter(Boolean))]}
module.exports={subscribe,listen,deliver,connections};
