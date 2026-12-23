'use strict';
const router=require('express').Router();
const main=require('../../services/main_display');
const merchandising=require('../../services/shop_merchandising');
router.post('/api/gm/main/internal/manage',async(req,res)=>{
 const secret=String(process.env.GPAY_TRUSTED_CALLER_KEY||'').trim();
 if(secret.length<32||req.get('x-gpay-trusted-caller')!==secret)return res.sendStatus(403);
 try{
  const items=await merchandising.manage(req.app.locals.pool,req.body||{});
  if(!items)return res.status(409).json({ok:false});
  res.json({ok:true,items});
 }catch(_){res.status(503).json({ok:false});}
});
const cache=new Map();
async function display(db,input){
 const ctx=main.context(input);
 if(!ctx||ctx.shop)return main.listing(db,input);
 const key=ctx.market+'/'+ctx.lang,now=Date.now();
 const existing=cache.get(key);
 if(existing&&existing.until>now)return existing.value;
 if(cache.size>=40)cache.delete(cache.keys().next().value);
 const value=main.listing(db,input);
 cache.set(key,{until:now+60000,value});
 try{return await value;}catch(err){cache.delete(key);throw err;}
}
for(const [method,path,action] of [['get','boost',merchandising.boosts],['get','display',display],['post','search-exposure',main.impressions],['post','search-detail',main.record]]){
 router[method]('/api/gm/main/'+path,async(req,res)=>{
  res.set('Cache-Control',method==='get'?'private, max-age=0':'no-store');
  try{
   const data=await action(req.app.locals.db||req.app.locals.pool,method==='get'?req.query:req.body||{});
   if(!data)return res.status(400).json({ok:false});
   res.json({ok:true,...data});
  }catch(e){
   console.error('[GM_MAIN]',path,e.code);
   res.set('Cache-Control','no-store').status(503).json({ok:false});
  }
 });
}
const guard=require('../gm_member_access_guard');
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
   body:JSON.stringify({member,lang:ctx.lang,device:String(body.device||'').slice(0,24),contact:body.contact||''})
  });
  if(!r.ok)return res.sendStatus(r.status===409?409:503);
  const {ok,shop,ticket}=await r.json();
  if(!ok)return res.sendStatus(503);
  if(body.contact)return ticket?res.json({ok:true,ticket}):res.sendStatus(409);
  if(!shop)return res.json({ok:true,shop:null});
  const {code,name,photo,revision,canAsk}=shop;
  return res.json({ok:true,shop:{code,name,photo,revision,canAsk}});
 }catch(_){return res.sendStatus(503)}
});
module.exports=router;