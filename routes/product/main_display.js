'use strict';
const router=require('express').Router();
const main=require('../../services/main_display');
const merchandising=require('../../services/shop_merchandising');
router.post('/api/gm/main/internal/manage',async(req,res)=>{
 const secret=String(process.env.GPAY_TRUSTED_CALLER_KEY||'').trim();
 if(secret.length<32||req.get('x-gpay-trusted-caller')!==secret)return res.sendStatus(403);
 try{
  const items=await merchandising.fromFit(req.app.locals.pool,req.body?.member,req.body?.shop,req.body||{});
  if(!items)return res.status(409).json({ok:false});
  res.json({ok:true,items});
 }catch(_){res.status(503).json({ok:false});}
});
const snapshot=require('../../services/main_snapshot');
const display=require('../../services/main_display_cache')(snapshot);
const compressedPages=new WeakMap(),localizedPages=new WeakMap();
function localized(data){
 if(localizedPages.has(data))return localizedPages.get(data);
 const page=require('../../services/main_files').compact(data);
 localizedPages.set(data,page);
 return page;
}
const gzip=require('node:util').promisify(require('node:zlib').gzip);
const unzip=require('node:util').promisify(require('node:zlib').gunzip);
router.get('/api/gm/main/catalog/:name',async(req,res)=>{
 const name=req.params.name;
 res.set('Cache-Control','no-store');
 if(!/^(current|version|[0-9]{6}(_[0-9]{4})?)[.]json$/.test(name))return res.sendStatus(404);
 try{
  const file=await snapshot.file(req.app.locals.db||req.app.locals.pool,req.query);
  if(!file)return res.sendStatus(404);
  const filename=file.version+'.json';
  if(name==='version.json')return res.json({version:file.version});
  if(name!==filename&&name!=='current.json')return res.status(409).json({version:file.version});
  res.set('Content-Disposition','inline; filename="'+filename+'"');
  res.vary('Accept-Encoding');
  res.type('json');
  if(req.get('accept-encoding')&&req.acceptsEncodings('gzip','identity')==='gzip'){
   return res.set('Content-Encoding','gzip').send(Buffer.from(file.content));
  }
  res.send(await unzip(file.content));
 }catch(e){console.error('[home file]',e.code||e.name);res.sendStatus(503);}
});
for(const [method,path,action] of [['get','boost',merchandising.boosts],['get','display',display],['post','search-exposure',main.impressions],['post','search-detail',main.record]]){
 router[method]('/api/gm/main/'+path,async(req,res)=>{
  res.set('Cache-Control',method==='get'?'private, max-age=0':'no-store');
  try{
   const started=Date.now();
   const db=req.app.locals.db||req.app.locals.pool;
   const prepared=path==='display'&&snapshot.ready(db,req.query);
   let data=prepared||await action(db,method==='get'?req.query:req.body||{});
   if(path==='display')res.set('Server-Timing','catalog;dur='+(Date.now()-started));
   if(!data)return res.status(400).json({ok:false});
   if(path==='display'){
    if(req.query.compact==='1')data=localized(data);
    res.vary('Accept-Encoding');
    if(req.acceptsEncodings('gzip','identity')==='gzip'&&req.get('accept-encoding')){
     let compressed=compressedPages.get(data);
     if(!compressed){
      compressed=await gzip(JSON.stringify({ok:true,...data}),{level:3});
      compressedPages.set(data,compressed);
     }
     return res.type('json').set('Content-Encoding','gzip').send(compressed);
    }
   }
   res.json({ok:true,...data});
  }catch(e){
   console.error('[GM_MAIN]',path,e.code);
   res.set('Cache-Control','no-store').status(503).json({ok:false});
  }
 });
}
const guard=require('../gm_member_access_guard');
const sales=require('../../services/shop_report');
router.post('/api/gm/main/withdrawal',async(req,res)=>{
 res.set('Cache-Control','no-store');
 const body=req.body||{};
 const member=body.action==='balance'?(guard.validateShopRead(req)||await require('../member').activeShopOwner(req,body.member)):guard.validateWithdrawal(req,body);
 if(!member||member!==body.member)return res.sendStatus(401);
 const api=require('../../services/shop_withdrawal'),db=req.app.locals.pool;
 try{
  const result=body.action==='balance'?await api.balance(db,member):
   body.action==='request'?await api.request(db,member,body):null;
  return result?res.json({ok:true,...result}):res.sendStatus(409);
 }catch(_){return res.sendStatus(503);}
});
router.post('/api/gm/main/order-contact',async(req,res)=>{
 res.set('Cache-Control','no-store');
 const member=guard.validateShopRead(req)||await require('../member').activeShopOwner(req,req.body?.member);
 if(!member||member!==req.body?.member)return res.sendStatus(401);
 try{
  if(req.body.action==='list'){
   const result=await req.app.locals.pool.query("SELECT a.order_no FROM gm_order_shop_attribution a JOIN gm_order o ON o.order_no=a.order_no AND o.member_id=a.buyer WHERE a.buyer=$1 AND a.state='assigned' AND lower(a.seller_id)<>lower(a.buyer) ORDER BY a.captured_at DESC LIMIT 50",[member]);
   return res.json({ok:true,orders:result.rows.map(x=>x.order_no)});
  }
  const target=await sales.contact(req.app.locals.pool,member,req.body.order);
  if(!target)return res.sendStatus(404);
  const key=String(process.env.GPAY_TRUSTED_CALLER_KEY||'').trim();
  if(key.length<32)return res.sendStatus(503);
  const r=await fetch('https://port-0-glomart-life-api-mss6kcqn688f1333.sel3.cloudtype.app/api/life/agent-room/internal/order-contact',{
   method:'POST',redirect:'error',signal:AbortSignal.timeout(5000),
   headers:{'Content-Type':'application/json','x-gpay-trusted-caller':key},
   body:JSON.stringify({member,...target})
  });
  if(!r.ok)return res.sendStatus(503);
  return res.json({ok:true,ticket:(await r.json()).ticket});
 }catch(_){return res.sendStatus(503);}
});
router.post('/api/gm/main/fit-display',async(req,res)=>{
 res.set('Cache-Control','no-store');
 const verified=guard.validate(req),b=req.body||{};
 const bearer=!verified&&/^Bearer ([A-Za-z0-9_-]+\.[A-Za-z0-9_-]+)$/.exec(req.get('authorization')||'');
 const agent=bearer&&require('../member').decodeAgentSession(bearer[1]);
 const member=verified||agent?.sub;
 if(!member||member!==b.member)return res.sendStatus(401);
 try{
  const key=String(process.env.GPAY_TRUSTED_CALLER_KEY||'').trim();
  if(key.length<32)return res.sendStatus(503);
  const base=String(process.env.GPAY_API_BASE_URL||'https://port-0-guppy-pay-api-mss6kcqn688f1333.sel3.cloudtype.app').replace(/\/+$/,'');
  const r=await fetch(base+'/api/gpay/customer-agents/internal/member-assignment?member_id='+encodeURIComponent(member),{
   redirect:'error',headers:{'x-gpay-trusted-caller':key},signal:AbortSignal.timeout(6000)});
  if(!r.ok)return res.sendStatus(503);
  const a=await r.json(),id=String(a.agency_id||'');
  if(!a.ok||!a.assigned||!/^[1-9]\d{0,15}$/.test(id))return res.sendStatus(403);
  if(agent&&String(agent.agent)!==id)return res.sendStatus(403);
  if(b.action==='option-sales'){
   const result=await require('../../services/shop_option_activity').report(req.app.locals.pool,member,'AG'+id.padStart(6,'0'),b.month,b.page,b.pids);
   return result?res.json({ok:true,...result}):res.sendStatus(400);
  }
  if(b.action==='sales'){
   const result=await sales.report(req.app.locals.pool,member,'AG'+id.padStart(6,'0'),b.day);
   return result?res.json({ok:true,...result}):res.sendStatus(400);
  }
  if(b.action==='check')return res.json({ok:true,agency_id:id});
  if(id!==String(b.agency_id)||!['list','fit','representative','detail-state','detail-put','detail-remove'].includes(b.action))return res.sendStatus(403);
  const items=await merchandising.fromFit(req.app.locals.pool,member,'AG'+id.padStart(6,'0'),b);
  return items?res.json({ok:true,items}):res.status(409).json({ok:false});
 }catch(_){return res.sendStatus(503);}
});
router.post('/api/gm/main/shop',async(req,res)=>{
 res.set('Cache-Control','no-store');
 const member=guard.validate(req),body=req.body||{},ctx=main.context({lang:body.lang});
 if(!member||member!==body.member)return res.sendStatus(401);
 if(!ctx||body.contact&&!/^AG\d{6,16}$/.test(body.contact))return res.sendStatus(400);
 const key=String(process.env.GPAY_TRUSTED_CALLER_KEY||'').trim();
 if(key.length<32)return res.sendStatus(503);
 try{
  const r=await fetch('https://port-0-glomart-life-api-mss6kcqn688f1333.sel3.cloudtype.app/api/life/agent-room/internal/shop',{
   method:'POST',redirect:'error',signal:AbortSignal.timeout(6500),
   headers:{'Content-Type':'application/json','x-gpay-trusted-caller':key},
   body:JSON.stringify({member,lang:ctx.lang,device:String(body.device||'').slice(0,24),contact:body.contact||'',visit:body.visit||''})
  });
  if(!r.ok)return res.sendStatus(r.status===409?409:503);
  const {ok,shop,ticket}=await r.json();
  if(!ok)return res.sendStatus(503);
  if(body.contact)return ticket?res.json({ok:true,ticket}):res.sendStatus(409);
  if(!shop)return res.json({ok:true,shop:null});
  const {code,name,photo,revision,canAsk}=shop;
  return res.json({ok:true,shop:{code,name,photo,revision,canAsk,...(typeof shop.intro==='string'?{intro:shop.intro}:{})}});
 }catch(_){return res.sendStatus(503)}
});
router.warmHome=db=>{snapshot.start(db);display.warm(db);};
module.exports=router;
