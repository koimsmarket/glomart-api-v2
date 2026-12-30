'use strict';
// Cache only the shop catalog. Member-specific ranking happens on the device.
module.exports=function createDisplay(main,clock=Date.now){
 const pools=new WeakMap();
 async function display(db,input,preload=false){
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
   if(!preload)entry.used=now;
   if(now<entry.until-(preload?15000:0))return entry.data;
  }else{
   if(cache.size>=80)cache.delete(cache.keys().next().value);
   entry={until:0,used:now};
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
  if(!preload&&entry.data&&now<entry.until+30000){
   entry.pending.catch(()=>{});
   return entry.data;
  }
  return entry.pending;
 }
 display.warm=db=>{
  const prime=async q=>{try{await display(db,q,true);}catch(e){console.warn('[home preload]',e.code);}};
  const tick=async()=>{
   const rows=[...(pools.get(db)||[])].reverse().filter(([,v])=>clock()-v.used<300000&&v.until<=clock()+15000);
   for(const [key] of rows.slice(0,3)){
    if(db.waitingCount)break;
    const [shop,market,lang,limit]=JSON.parse(key);
    await prime({shop,market,lang,limit});
   }
   setTimeout(tick,10000).unref();
  };
  setTimeout(async()=>{
   await prime({lang:'ko',limit:36});
   try{
    const {rows}=await db.query("SELECT shop FROM gm_order_shop_attribution WHERE state='assigned' AND shop<>'' ORDER BY captured_at DESC LIMIT 1");
    if(rows[0]?.shop)await prime({lang:'ko',shop:rows[0].shop,limit:36});
   }catch(e){console.warn('[home preload shop]',e.code);}
   await tick();
  },3500).unref();
 };
 return display;
};
