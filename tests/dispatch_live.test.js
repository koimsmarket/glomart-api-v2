'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),{EventEmitter}=require('node:events');
const {subscribe,deliver}=require('../auto-order/services/dispatch_live');
test('only the responsible shop and HQ get hints; no order data or work is sent to the browser',async t=>{
 const watch=(member,ok=true)=>{
  const stream=new EventEmitter(),seen=[];
  stream.set=()=>{};stream.write=s=>{seen.push(JSON.parse(s));return true;};
  stream.end=()=>stream.emit('close');
  t.after(stream.end);
  subscribe(stream,member,()=>ok);
  return seen;
 };
 const owner={id:'A',shop:'1'},hq=watch(null),mine=watch(owner),other=watch({id:'B',shop:'1'}),stale=watch(owner,false),moved=watch({id:'A',shop:'2'});
 let wakes=0;
 const pool={query:async()=>({rows:[{member_id:'A',shop:'1'}]})};
 for(const event of ['paid:secret','assign:7','cancel:secret','other:ignored'])
  await deliver(pool,event,()=>wakes++);
 await new Promise(setImmediate);
 assert.equal(wakes,1);
 const kinds=(...names)=>names.map(kind=>({kind}));
 await new Promise(setImmediate);
 assert.deepEqual(hq,kinds('ready','paid','assign','cancel'));
 assert.deepEqual(mine,kinds('ready','assign','cancel'));
 for(const blocked of [other,moved,stale])assert.deepEqual(blocked,kinds('ready'));
});
test('only committed checkout, assignment and cancellation changes notify',async t=>{
 const {PGlite}=require(process.env.SHOP_TEST_PGLITE||'@electric-sql/pglite');
 const db=new PGlite();t.after(()=>db.close());
 await db.exec('CREATE TABLE gm_order(customer_status text,order_no text,payment_status text);CREATE TABLE gm_dispatch_assignment(work_id bigint,member_id text,shop text);CREATE TABLE gm_dispatch_auto(work_id bigint,held boolean,note text);CREATE TABLE gm_dispatch_inbox(order_no text);');
 await db.exec(require('fs').readFileSync('migrations/173_dispatch_live.sql','utf8'));
 const seen=[];
 await db.listen('gm_dispatch_live',m=>seen.push(m));
 await db.exec("BEGIN;INSERT INTO gm_order VALUES('NONE','rollback','paid');ROLLBACK;");
 await db.exec("INSERT INTO gm_order VALUES('NONE','1','paid');UPDATE gm_order SET payment_status='PAID';INSERT INTO gm_dispatch_assignment VALUES(9,'shop','1');UPDATE gm_order SET customer_status='CANCEL_REQUESTED';UPDATE gm_order SET customer_status='CANCEL_REQUESTED';");
 assert.deepEqual(seen,['paid:1','assign:9','cancel:1']);
});
test('open shop receives a burst and wakes the assigned worker once without opening a window',async()=>{
 const vm=require('node:vm'),source=require('node:fs').readFileSync('public/dispatch/manual.js','utf8');
 const listeners={},started=[],calls=[];
 const root={children:[],append(e){this.children.push(e)}};
 const work={querySelector:key=>key==='.liveControls'?root.children[0]:null};
 const document={getElementById:()=>work,documentElement:{hasAttribute:()=>true},createElement:()=>({...root,isConnected:true,children:[]})};
 const window={addEventListener:(k,v)=>listeners[k]=v,dispatchEvent:e=>started.push(e.detail)};
 let ready=false,update;
 const payloads=[];
 const fetch=async (url,opts)=>{payloads.push(JSON.parse(opts.body));calls.push(url);return {ok:true,json:async()=>ready?{jobId:8}:{}};};
 vm.runInNewContext(source.slice(0,source.indexOf('function mall('))+source.slice(source.indexOf("window.addEventListener('gm-live-auth'"),source.indexOf("window.addEventListener('gm-prepared'"))+
 "autoControls(root,{id:1,login:'shop',mall:'CPKR'},true)",{document,root,fetch,window,AbortSignal,localStorage:{getItem:()=>null},CustomEvent:class{constructor(k,o){this.detail=o.detail}},setInterval(){},clearTimeout(){},setTimeout(fn,ms){if(ms===100)update=fn;}});
 await new Promise(setImmediate);
 ready=true;
 listeners['gm-dispatch-live']();listeners['gm-dispatch-live']();update();
 await new Promise(setImmediate);
 listeners['gm-dispatch-live']();update();
 assert.deepEqual(calls,['/api/dispatch/poll','/api/dispatch/poll']);
 assert.deepEqual(started,['8']);
 const controls=root.children[0];
 // The button must not dispatch another prepare event, even while the worker is busy.
 ready=false;
 await controls.children[2].onclick();
 assert.equal(calls.length,3);
 assert.equal(payloads[2].heartbeat,true);
 assert.deepEqual(started,['8']);
});
test('live probes cannot reach production scheduler or other screens',async t=>{
 const shown=[];
 for(const probe of [true,false]){
  const stream=new EventEmitter();
  stream.set=()=>{};stream.write=x=>{shown.push([probe,JSON.parse(x).kind]);return true;};
  stream.end=()=>stream.emit('close');t.after(stream.end);
  subscribe(stream,null,()=>true,probe);
 }
 shown.length=0;
 for(const kind of ['paid','assign','cancel'])await deliver({},'probe:'+kind+':12345678',()=>assert.fail());
 await new Promise(setImmediate);
 await new Promise(setImmediate);
 assert.deepEqual(shown,['paid','assign','cancel'].map(k=>[true,'probe:'+k+':12345678']));
});
test('slow authorization cannot reverse paid, assigned and cancelled signals',async t=>{
 const shown=[],stream=new EventEmitter();
 stream.set=()=>{};stream.write=x=>{shown.push(JSON.parse(x).kind);return true;};
 stream.end=()=>stream.emit('close');t.after(stream.end);
 let resolve;
 const first=new Promise(r=>resolve=r);let attempts=0;
 subscribe(stream,null,()=>++attempts===1?first:true,true);
 for(const kind of ['paid','assign','cancel'])await deliver({},'probe:'+kind+':12345678',()=>assert.fail());
 await new Promise(setImmediate);
 assert.deepEqual(shown,['ready']);
 resolve(true);
 await new Promise(setImmediate);
 assert.deepEqual(shown,['ready','probe:paid:12345678','probe:assign:12345678','probe:cancel:12345678']);
});

test('HQ displays a paid signal immediately and catches up once after editing',()=>{
 const vm=require('node:vm'),source=require('node:fs').readFileSync('public/dispatch/live.js','utf8');
 const timers=[],events=[],nodes={};let editing=true;
 const ctx={location:{pathname:'/auto-order/',search:''},URLSearchParams,Event,
  document:{createElement:()=>({style:{},setAttribute(){}}),body:{prepend:n=>{nodes[n.id]=n;}},
   getElementById:id=>nodes[id],querySelector:()=>null,activeElement:{matches:()=>editing}},
  window:{addEventListener(){},dispatchEvent:e=>events.push(e.type)},
  setTimeout:(fn,ms)=>{if(ms!==120)timers.push(fn);return timers.length;},clearTimeout(){}};
 vm.runInNewContext(source.replace('function stop(){','window.notify=notify;function stop(){'),ctx);
 ctx.window.notify('paid');assert.match(nodes['dispatch-live-status'].textContent,/새 결제 주문/);
 ctx.window.notify('assign');assert.equal(timers.length,1);
 timers.shift()();assert.deepEqual(events,[]);
 editing=false;timers.shift()();assert.deepEqual(events,['gm-hq-refresh']);
});
