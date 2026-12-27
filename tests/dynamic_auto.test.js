'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),vm=require('node:vm'),fs=require('node:fs');
const tick=()=>new Promise(done=>setImmediate(done));
test('mng accepts a valid scoped Dynamic ticket without admin cookies and rejects unrelated or invalid requests',async t=>{
 const express=require('express'),hash=require('node:crypto').createHash;
 const app=express(),token='b'.repeat(64),workerId=require('node:crypto').randomUUID();
 app.use(require('../routes/business_portal'));app.use(express.json());
 app.post('/api/gm/work-run/:action',require('../routes/builder/runs').step);
 app.locals.pool={async query(sql,args){
  if(sql.startsWith('SELECT scope'))return {rows:args[0]===hash('sha256').update(token).digest('hex')?[{scope:{type:'dynamic',workerId,count:10}}]:[]};
  return {rowCount:1};
 }};
 const server=app.listen(0,'127.0.0.1');t.after(()=>server.close());
 await new Promise(resolve=>server.once('listening',resolve));
 const call=(action,key=token,id=workerId,origin='https://mng.glomart.kr')=>new Promise((resolve,reject)=>{
 const req=require('node:http').request({host:'127.0.0.1',port:server.address().port,method:'POST',path:'/api/gm/work-run/'+action,
 headers:{host:'mng.glomart.kr',origin,'content-type':'application/json','x-gm-run':key}},res=>{res.resume();resolve(res.statusCode)});
 req.on('error',reject);req.end(JSON.stringify({workerId:id}));
 });
 assert.equal(await call('heartbeat'),200);
 assert.equal(await call('heartbeat','c'.repeat(64)),403);
 assert.equal(await call('heartbeat',token,'wrong'),403);
 assert.equal(await call('heartbeat',token,workerId,'https://other.invalid'),401);
 assert.equal(await call('save'),403);
 assert.equal(await call('csv'),401);
});
async function shop(roles,paused=false){
 const els={},calls=[],intervals=[],listeners={},store=new Map();
 const el=id=>els[id]??={hidden:true,elements:{device:{}}};
 const ctx={document:{getElementById:el},window:{addEventListener:(k,f)=>listeners[k]=f},navigator:{userAgent:'',locks:{request:(k,opt,fn)=>fn({})}},
 AbortSignal,localStorage:{getItem:k=>store.get(k),setItem:(k,v)=>store.set(k,v),removeItem:k=>store.delete(k)},
 setInterval:fn=>intervals.push(fn),setTimeout:()=>1,clearTimeout:()=>{},
 fetch:async(url,opts)=>{const action=url.split('/').pop();calls.push(action);return {ok:true,status:200,json:async()=>action==='info'?{shop:'test',roles,paused,device:'pc'}:{}}}};
 vm.runInNewContext(fs.readFileSync(require.resolve('../public/shop-translation/run.js'),'utf8'),ctx);
 await tick();return {el,calls,retry:async()=>{intervals.forEach(f=>f());await tick();}};
}
test('approved Dynamic shop starts automatically, stays single, pauses and resumes',async()=>{
 const s=await shop(['dynamic','fill']);await s.retry();assert.deepEqual(s.calls,['info','next']);
 s.el('stop').onclick();await s.retry();await s.retry();assert.deepEqual(s.calls,['info','next','paused']);
 s.el('start').onclick();await tick();assert.equal(s.calls.at(-1),'next');
});
test('paused and fill-only devices are not silently started',async()=>{
 for(const s of [await shop(['dynamic'],true),await shop(['fill'])]){await s.retry();assert.deepEqual(s.calls,['info']);}
});
test('HQ retries failed start and 429, retains scoped run and respects manual stop',async()=>{
 const src=fs.readFileSync(require.resolve('../public/builder/GM_BUILDER_RUNTIME_CONFIG.js'),'utf8');
 let begin=0,claims=0,finished=0,open;
 const timers=[],els={};
 const get=id=>els[id]??={value:'10',reportValidity:()=>true,addEventListener(k,f){this[k]=f}};
 const ctx={window:{addEventListener(k,f){if(k==='DOMContentLoaded'&&!open)open=f}},document:{getElementById:get},
  navigator:{},AbortController,AbortSignal,crypto:require('node:crypto'),watchOtherBuilderTabs:()=>null,
  setInterval(){},clearInterval(){},setTimeout(f,ms){timers.push({f,ms})},clearTimeout(){},
  pcGoogleTranslationHalted:false,pcGoogleResumeAt:0,
  beginBuilderRun:async()=>{if(++begin===1)throw Error('offline');return 'test'},
  finishBuilderRun:()=>finished++,
  workRequest:async(token,action,b,signal)=>{
   assert.equal(token,'test');
   if(action==='claim'){
    if(++claims===1)return {ok:false,status:429,json:async()=>({error:'wait'})};
    return new Promise((_,reject)=>signal.addEventListener('abort',()=>reject(Error('stop'))));
   }
   return {ok:true,json:async()=>({ok:true})};
  }};
 vm.runInNewContext(src.slice(src.indexOf('// Dynamic jobs use')),ctx);
 open();await tick();
 assert.equal(timers[0].ms,2000);timers.shift().f();await tick();
 assert.equal(timers[0].ms,300000);timers.shift().f();await tick();
 assert.equal(begin,2);assert.equal(claims,2);assert.equal(finished,0);
 get('gmDynamicStop').click();await tick();assert.equal(finished,1);assert.equal(timers.length,0);
});
