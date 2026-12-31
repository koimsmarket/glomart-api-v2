'use strict';
// Ephemeral, per process. Only completed purchases from the member's actual page.
// No dispatch work is created, even if the browser disconnects.
const tasks=new Map(),online=new Map(),waiting=new Map();
function take(profile){
 const id=String(profile);
 online.set(id,Date.now()+28000);
 for(const t of tasks.values())if(t.profile===id&&!t.taken&&!t.done){
  t.taken=true;
  return {vendor:t.vendor,item:t.item,invoice:t.invoice};
 }
 return {};
}
function wait(profile){
 const id=String(profile);
 online.set(id,Date.now()+28000);
 if([...tasks.values()].some(t=>t.profile===id&&!t.taken&&!t.done))return;
 return new Promise(resolve=>{
  waiting.get(id)?.();
  const timer=setTimeout(finish,16000);
  function finish(){clearTimeout(timer);waiting.delete(id);resolve()}
  waiting.set(id,finish);
 });
}
function committed(b){
 const t=tasks.get(b.vendor);
 if(t?.taken&&t.item===b.item&&(!t.invoice||t.invoice===b.invoice)&&!t.done){
  t.done=true;t.resolve(true);
 }
}
async function refresh(pool,orders){
 const now=Date.now();
 for(const [k,v] of online)if(v<now)online.delete(k);
 if(!online.size||!orders.length)return false;
 const {rows}=await pool.query(`SELECT j.profile_id::text profile,j.vendor_no vendor,
   split_part(regexp_replace(i.pi_ii_vi,'^CPKR_',''),'_',3) item,i.tracking_number invoice
 FROM gm_dispatch_job j JOIN gm_dispatch_result r ON r.job_id=j.id
 JOIN gm_order_item i ON i.order_no=j.order_no AND i.mall_code=j.mall
 JOIN gm_order g ON g.order_no=j.order_no
 WHERE j.order_no=ANY($1::text[]) AND j.state='DONE' AND j.mall='CPKR'
 AND j.profile_id::text=ANY($2::text[]) AND r.confirmed_at IS NOT NULL AND r.payer_shop=j.shop
 AND g.seller_status IN ('PREPARING','SHIPPING') AND g.purchase_confirmed_at IS NULL
 AND upper(coalesce(g.cancel_status,'')) IN ('','NONE','N')
 AND (SELECT count(*) FROM gm_order_item WHERE order_no=j.order_no)=1`,
 [orders.map(o=>o.order_no),[...online.keys()]]);
 const jobs=[];
 for(const row of rows){
  if(![row.vendor,row.item].every(x=>/^[1-9]\d{6,24}$/.test(x)))continue;
  let t=tasks.get(row.vendor);
  if(!t){
   t={...row};
   t.promise=new Promise(resolve=>{t.resolve=resolve});
   tasks.set(t.vendor,t);
   setTimeout(()=>{tasks.delete(t.vendor);t.resolve(false)},30000).unref();
   waiting.get(t.profile)?.();
  }
  if(!t.done)jobs.push(t.promise);
 }
 if(!jobs.length)return false;
 let timer;
 try{
  await Promise.race([Promise.all(jobs),new Promise(resolve=>{timer=setTimeout(resolve,5500)})]);
  return rows.some(r=>tasks.get(r.vendor)?.done);
 }finally{clearTimeout(timer)}
}
function canRefresh(orders){
 const now=Date.now();
 return [...online.values()].some(until=>until>now)&&orders.some(o=>
   ['PREPARING','SHIPPING'].includes(o.seller_status)&&!o.purchase_confirmed_at&&
   ['','NONE','N'].includes(String(o.cancel_status||'').toUpperCase()));
}
module.exports={refresh,take,wait,committed,canRefresh};
