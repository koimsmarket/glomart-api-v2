'use strict';
const {request}=require('../services/product/web_catalog');
const limits=new Map();
module.exports=async(req,res)=>{
 res.set('Cache-Control','no-store');
 if(!['https://m.glomart.kr','https://glomart.kr','https://www.glomart.kr'].includes(req.get('origin'))||!req.is('application/json'))return res.sendStatus(403);
 const b=req.body||{};
 if(Buffer.byteLength(JSON.stringify(b))>1500)return res.sendStatus(400);
 const now=Date.now();
 for(const [key,item] of limits)if(item.until<=now)limits.delete(key);
 const read=['status','regions'].includes(b.op),key=req.ip+':'+read;
 const cap=limits.get(key)||{count:0,until:now+60000};limits.set(key,cap);
 if(++cap.count>(read?1200:80))return res.sendStatus(429);
 try{return res.json(await request(req.app.locals.pool,b));}
 catch(e){console.warn('[web-catalog]',e.code||e.status||'unavailable');return res.status(e.status||503).json({state:'failed'});}
};
