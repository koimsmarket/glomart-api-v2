'use strict';
const router=require('express').Router();
const main=require('../../services/main_display');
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
for(const [method,path,action] of [['get','display',display],['post','search-exposure',main.impressions],['post','search-detail',main.record]]){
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
module.exports=router;