'use strict';
const crypto=require('node:crypto');
const {render,labels}=require('./dispatch_push_text');
const {grant}=require('./manual_dispatch');
async function recipients(pool,shop,self=null){
 const {rows}=await pool.query(`SELECT g.member_id,g.kind,g.shop,m.language_code FROM gm_dispatch_grant g
 LEFT JOIN gm_member m ON m.member_id=g.member_id
 WHERE g.enabled AND (g.kind='HQ' OR g.shop=$1) AND ($2::text IS NULL OR g.member_id=$2)
 AND coalesce(m.allow_message_personal,'Y')='Y'`,[shop,self]);
 const targets=new Map();
 for(const r of rows){
  if(r.kind==='BUSINESS'){
   try{const current=await grant(pool,r.member_id);if(current.shop!==shop||current.kind!=='BUSINESS')continue}
   catch(e){if(e.status===403)continue;throw e}
  }
  const roles=[];
  if(r.kind==='HQ')roles.push('HQ');
  if(r.shop===shop&&(r.kind==='BUSINESS'||(shop==='AG000001'&&r.member_id==='derzon')))roles.push('SHOP');
  if(roles.length)targets.set(r.member_id,{...r,roles});
 }
 return [...targets.values()];
}
async function send(payload){
 const token=process.env.GM_MESSAGE_FCM_BRIDGE_TOKEN?.trim(),url=new URL(process.env.GM_MESSAGE_FCM_BRIDGE_URL);
 if(!token||url.protocol!=='https:'||url.pathname!=='/api/life/internal/glomart-notification')throw Error('bridge');
 const res=await fetch(url,{method:'POST',redirect:'error',signal:AbortSignal.timeout(10000),
 headers:{'Content-Type':'application/json',Authorization:'Bearer '+token},body:JSON.stringify(payload)});
 if(!res.ok)throw Error('bridge');
 const result=await res.json();
 if(!result.ok||!(Number(result.sent)>0))throw Error('no delivery');
 return {sent:Number(result.sent),languages:result.languages};
}
function packet(row,target,probe=false){
 const event_type='DISPATCH_'+(probe?'TEST_':'')+row.kind.toUpperCase();
 const member_id=target.member_id;
 const message_no='GP'+crypto.createHash('sha256').update(JSON.stringify([event_type,String(row.id),member_id])).digest('hex').slice(0,30);
 const variants=Object.fromEntries(Object.keys(labels).map(lang=>[lang,render(lang,row.kind,row.shop,probe,row.order_no)]));
 return {member_id,message_no,event_type,variants,request_id:Number(row.id),...render(target.language_code,row.kind,row.shop,probe,row.order_no)};
}
async function processRow(pool,row,deliver){
 const {rows:[order]}=await pool.query(`SELECT coalesce(t.shop,'AG000001') shop,g.customer_status,
 EXISTS(SELECT 1 FROM gm_order_item i WHERE i.order_no=g.order_no) OR
 EXISTS(SELECT 1 FROM gm_auto_order a WHERE a.order_no=g.order_no) AS has_items
 FROM gm_order g LEFT JOIN gm_order_shop_attribution t USING(order_no) WHERE g.order_no=$1`,[row.order_no]);
 if(!order?.has_items)throw Error('items');
 if(row.kind==='paid'&&/^CANCEL|^REFUND/i.test(order.customer_status))return 'superseded';
 if(row.kind==='auth'){
  if(/^CANCEL|^REFUND/i.test(order.customer_status))return 'superseded';
  const active=await pool.query(`SELECT 1 FROM gm_auto_order_work w JOIN gm_auto_order a USING(auto_order_no)
   WHERE w.work_id=$1 AND a.order_no=$2 AND w.work_status='RUNNING' AND a.process_status='RUNNING'
   AND nullif(a.mall_order_no,'') IS NULL AND a.cancel_status='NONE'
   AND now()<$3::timestamptz+interval '5 minutes'`,[row.auth_work,row.order_no,row.created_at]);
  if(!active.rows.length)return 'superseded';
 }
 row.shop=row.kind==='auth'?row.auth_shop:order.shop;
 const targets=await recipients(pool,row.shop);
 if(!targets.length)throw Error('recipient');
 const results=await Promise.allSettled(targets.filter(t=>!row.delivered.includes(t.member_id)).map(async target=>{
  const p=packet(row,target);
  await pool.query(`INSERT INTO gm_message_personal(message_no,member_id,message_type,title,message,move_type,move_value,action_json,priority)
  VALUES($1,$2,'NOTICE',$3,$4,'URL',$5,$6::jsonb,$7) ON CONFLICT(message_no) DO NOTHING`,
  [p.message_no,p.member_id,p.title,row.kind==='auth'?p.body:p.body+' · '+row.order_no,target.kind==='HQ'?'https://mng.glomart.kr/auto-order/auto/auto_order.html':'https://biz.glomart.kr/dispatch/',
   JSON.stringify({event_type:p.event_type,order_no:row.order_no,shop:row.shop}),row.kind==='paid'?'NORMAL':'HIGH']);
  await deliver(p);
  await pool.query('UPDATE gm_dispatch_push SET delivered=array_append(delivered,$2::text) WHERE id=$1',[row.id,p.member_id]);
 }));
 if(results.some(r=>r.status==='rejected'))throw Error('partial');
 return 'sent';
}
async function drain(pool,deliver=send){
 const {rows}=await pool.query(`WITH batch AS (SELECT id FROM gm_dispatch_push WHERE due<=now()
 ORDER BY due,id LIMIT 12 FOR UPDATE SKIP LOCKED)
 UPDATE gm_dispatch_push p SET due=now()+interval '2 minutes',tries=tries+1 FROM batch
 WHERE p.id=batch.id RETURNING p.*`);
 await Promise.all(rows.map(async row=>{
  let status;
  try{status=await processRow(pool,row,deliver)}
  catch{status=row.tries<5?'pending':'failed';console.warn('[dispatch-push]',row.id,status)}
  await pool.query(`UPDATE gm_dispatch_push SET status=$2,due=CASE WHEN $2='pending' THEN now()+
    interval '1 second'*(tries*tries+1) ELSE NULL END WHERE id=$1 AND tries=$3`,[row.id,status,row.tries]);
 }));
}
function start(pool){
 let busy=false;
 async function run(){if(busy)return;busy=true;try{await drain(pool)}catch(e){console.warn('[dispatch-push] queue',e.code)}finally{busy=false}}
 setInterval(run,1000).unref();void run();
}
let next=0;
async function probe(pool,member,deliver=send){
 if(member!=='derzon'||Date.now()<next)return {ok:false};
 next=Date.now()+60000;
 const shop='AG000001',targets=await recipients(pool,shop,member);
 if(targets.length!==1||targets[0].roles.length!==2)return {ok:false};
 const results=[];
 for(const kind of ['paid','cancel']){
  const p=packet({id:Date.now(),kind,shop},targets[0],true);
  const ack=await deliver(p);
  results.push({kind,sent:ack.sent||ack,lang:ack.languages?.join(', ')||p.source_lang});
 }
 return {ok:true,roles:targets[0].roles,results};
}
module.exports={start,drain,probe,recipients,packet};
