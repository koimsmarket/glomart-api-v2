'use strict';
const router=require('express').Router();
const main=require('../../services/main_display');
for(const [method,path,action] of [['get','display',main.listing],['post','search-exposure',main.impressions],['post','search-detail',main.record]]){
 router[method]('/api/gm/main/'+path,async(req,res)=>{
  res.set('Cache-Control',method==='get'?'private, max-age=60':'no-store');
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