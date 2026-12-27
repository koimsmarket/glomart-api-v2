'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {driver}=require('../auto-order-client/pc-runner/manual/cancel-browser.cjs');
test('isolated web cancellation rejects checkout, unlisted requests and manual clicks, then clears context',async()=>{
 let route,stop,init,aborted=0,passed=0,closed=false,cleared=false,logout='';
 const context={exposeBinding:async(k,fn)=>{stop=fn;},addInitScript:async fn=>{init=fn;},
 routeWebSocket:async()=>{},newPage:async()=>({on(){}}),on(){},route:async(_,fn)=>{route=fn;},
 request:{get:async url=>{logout=url;return {status:()=>302};}},clearCookies:async()=>{cleared=true;}};
 const chromium={launch:async opts=>{assert.ok(opts.headless&&opts.chromiumSandbox);return {newContext:async()=>context,close:async()=>{closed=true;}};}};
 const adapter={routes:new Set(['GET https://www.coupang.com/test','GET https://www.coupang.com/checkout']),permitted:()=>true,bindPage:()=>({verifyLogout:async()=>false})};
 const ac=new AbortController();
 const session=await driver(chromium,adapter).createIsolated({signal:ac.signal,interrupt:()=>ac.abort()});
 const request=path=>route({request:()=>({url:()=>'https://www.coupang.com/'+path,method:()=>'GET'}),abort:()=>aborted++,continue:()=>passed++});
 await request('test');await request('checkout');await request('other');await request('test');
 assert.equal(passed,1);assert.equal(aborted,3);assert.ok(ac.signal.aborted);
 const listeners={};let stopped=0;
 require('node:vm').runInNewContext('('+init.toString()+')()',{window:{addEventListener:(k,fn)=>listeners[k]=fn,glomartStop(){stopped++;stop();}}});
 listeners.click({isTrusted:false});assert.equal(stopped,0);
 for(const type of ['keydown','pointerdown','click','paste'])listeners[type]({isTrusted:true,preventDefault(){},stopImmediatePropagation(){}});
 assert.equal(stopped,4);
 await assert.rejects(session.logout(),/unconfirmed/);
 await session.destroy();
 assert.match(logout,/logout\.pang$/);assert.ok(cleared&&closed);
});
