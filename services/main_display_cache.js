'use strict';
// Cache only the shop catalog. Member-specific ranking happens on the device.
module.exports=function createDisplay(main,clock=Date.now){
 const pools=new WeakMap();
 return async function display(db,input){
  const ctx=main.context(input);
  if(!ctx)return null;
  if(!pools.has(db))pools.set(db,new Map());
  const cache=pools.get(db);
  const key=JSON.stringify([ctx.shop,ctx.market,ctx.lang,String(input.limit)==='36'?36:9]);
  const now=clock();
  let entry=cache.get(key);
  if(entry){
   cache.delete(key);
   cache.set(key,entry);
   if(now<entry.until)return entry.data;
  }else{
   if(cache.size>=80)cache.delete(cache.keys().next().value);
   entry={until:0};
   cache.set(key,entry);
  }
  if(!entry.pending){
   entry.pending=Promise.resolve().then(()=>main.listing(db,input)).then(data=>{
    if(data?.recommended?.length||data?.new?.length){
     entry.data=data;
     entry.until=clock()+60000;
    }
    return data;
   }).finally(()=>{entry.pending=null;});
  }
  // Allow a bounded refresh window for display only. Never extend it on failure.
  if(entry.data&&now<entry.until+30000){
   entry.pending.catch(()=>{});
   return entry.data;
  }
  return entry.pending;
 };
};
