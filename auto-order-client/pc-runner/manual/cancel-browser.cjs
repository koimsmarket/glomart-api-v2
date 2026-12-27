'use strict';
const {blockInput}=require('./cancel-only.cjs');
// Dedicated Playwright browser, never CDP-attached to a personal profile.
// Only audited, exact origin+path pairs. The supplier adapter must additionally
// validate query/body, including order number. No routes are learned at runtime.
function driver(chromium,adapter){
 return {async createIsolated({interrupt,signal}){
  const browser=await chromium.launch({headless:true,chromiumSandbox:true,timeout:15000});
  try{
   signal.throwIfAborted();
   const context=await browser.newContext({acceptDownloads:false,serviceWorkers:'block',permissions:[]});
   let closing=false;
   await context.exposeBinding('glomartStop',()=>{if(!closing)interrupt();});
   await context.addInitScript(blockInput);
   await context.routeWebSocket('**/*',socket=>socket.close());
   const page=await context.newPage();
   context.on('page',p=>{if(p!==page){interrupt();void p.close().catch(()=>{});}});
   page.on('dialog',dialog=>{interrupt();void dialog.dismiss().catch(()=>{});});
   page.on('download',()=>interrupt());
   page.on('crash',()=>interrupt());
   await context.route('**/*',async route=>{
    const r=route.request();
    if(closing||signal.aborted)return route.abort();
    try{
     const u=new URL(r.url());
     if(u.protocol==='https:'&&!u.username&&!u.password&&!u.port&&
      ['www.coupang.com','login.coupang.com','mc.coupang.com','order.coupang.com','image.coupangcdn.com'].includes(u.hostname)&&
      !/checkout|payment|coupay|purchase|cart|buyNow|placeOrder/i.test(decodeURIComponent(u.pathname))&&
      adapter.routes.has(r.method()+' '+u.origin+u.pathname)&&adapter.permitted(r)===true)return route.continue();
    }catch{}
    interrupt();return route.abort();
   });
   const operations=adapter.bindPage(page);
   return {
    authenticate:(...args)=>operations.authenticate(...args),
    inspectCancellation:(...args)=>operations.inspectCancellation(...args),
    submitCancellation:(...args)=>operations.submitCancellation(...args),
    async logout(){
     closing=true;
     // Independent request shares only this ephemeral context's cookies.
     const res=await context.request.get('https://login.coupang.com/login/logout.pang',{maxRedirects:0,timeout:2500});
     if(![200,302,303].includes(res.status())||await operations.verifyLogout(context.request)!==true)throw Error('logout unconfirmed');
    },
    async destroy(){
     closing=true;
     try{await context.clearCookies();}finally{await browser.close();}
    }
   };
  }catch(e){await browser.close();throw e;}
 }};
}
module.exports={driver};
