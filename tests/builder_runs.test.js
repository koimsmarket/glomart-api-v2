'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const runs=require('../routes/builder/runs');
const fill=require('../services/product/i18n_fill');
const langs=fill.scanLanguages;
const gatePath='/api/gm/builder/runs/start';
const workerId='12345678-1234-1234-1234-123456789abc';
const item={type:'OPTION',mall_code:'ALKR',code:'42',source_text:'sample',missing:['en']};
test('fixed languages, approved filter and assigned sources',()=>{
 const job=runs.scope({type:'product',lang:'en',priority:1,filters:['missing']},langs);
 const batch=runs.allowedBatch(job,{items:[item],filter:'missing'});
 const b={lang:'en',filter:'missing',items:[item]};
 runs.validate(job,'save',b,batch);
 for(const change of [{lang:'vi'},{filter:'refresh'},{items:[{...item,code:'43'}]}])
   assert.throws(()=>runs.validate(job,'save',{...b,...change},batch),/DENIED/);
 assert.throws(()=>runs.scope({type:'product',priority:2,lang:'en',filters:['missing']},langs));
 assert.throws(()=>runs.scope({type:'delete'},langs));
 assert.equal(langs.length,24);
});
test('SmartFit, category, dictionary, dynamic and exports stay separate',()=>{
 const job={type:'smartfit',kind:'space'};
 const i={id:'4',sourceLang:'ko',fields:{title:{text:'abc',missing:['vi']}}};
 const keys=runs.allowedBatch(job,{items:[i]});
 const b={...i,kind:'space',lang:'vi',fields:{title:{source:'abc',text:'abcd'}}};
 runs.validate(job,'save',b,keys);
 assert.throws(()=>runs.validate(job,'save',{...b,kind:'template'},keys));
 const dyn=runs.scope({type:'dynamic',workerId,count:10});
 runs.validate(dyn,'claim',{workerId,count:10});
 assert.throws(()=>runs.validate(dyn,'claim',{workerId,count:11}));
 assert.throws(()=>runs.validate(dyn,'release',{workerId:'other'}));
 for(const type of ['dictionary','category']){
   runs.validate({type},'next',{});
   assert.throws(()=>runs.validate({type},'publish',{}));
 }
 const backup={type:'export',tables:['products']};
 runs.validate(backup,'csv',{table:'products'});
 assert.throws(()=>runs.validate(backup,'csv',{table:'members'}));
});
test('expiry after idle and absolute limits blocks new runs but existing job continues and can finish',async t=>{
 const pw=require('../routes/GM_MEMBER_PASSWORD');
 t.mock.method(pw,'gmVerifyHash',async()=>true);
 const {middleware}=require('../routes/admin_session_gate');
 const {protectedOperation}=require('../routes/builder/admin_reauth');
 let now=Date.now(),stored;
 t.mock.method(Date,'now',()=>now);
 t.mock.method(fill,'nextPc',async()=>({items:[item],filter:'missing'}));
 t.mock.method(fill,'savePc',async()=>({saved:1}));
 const pool={async query(sql,args){
   if(sql.startsWith('SELECT password'))return {rows:[{password_hash:'fixture'}]};
   if(sql.startsWith('INSERT'))stored={key:args[0],scope:JSON.parse(args[1]),batch:[]};
   if(sql.startsWith('SELECT scope'))return {rows:stored?.key===args[0]?[stored]:[]};
   if(sql.includes('SET batch='))stored.batch=JSON.parse(args[1]);
   if(sql.startsWith('DELETE')&&args)stored=null;
   return {rowCount:1};
 }};
 let headers={origin:'https://example.test',host:'example.test'};
 async function send(path,body={},action){
   const req={path,method:path.endsWith('/status')?'GET':'POST',body,app:{locals:{pool}},params:{action},headers,get:k=>headers[k],is:()=>true};
   const res={code:200,set(k,v){if(k==='Set-Cookie')headers.cookie=v.split(';')[0];return this},
     status(c){this.code=c;return this},json(d){this.data=d}};
   await middleware(req,res,()=>action?runs.step(req,res):runs.start(req,res));
   return res;
 }
 const login=()=>send('/gm-admin-auth/login',{password:'fixture'});
 const start=()=>send(gatePath,{type:'continuous'});
 const step=(a,b)=>send('/api/gm/work-run/'+a,b,a);
 assert.ok(protectedOperation({method:'POST',path:gatePath,body:{type:'export'}}));
 assert.equal((await start()).code,401);
 await login();
 headers['x-gm-run']=(await start()).data.token;
 assert.match(headers['x-gm-run'],/^[a-f0-9]{64}$/);
 assert.notEqual(stored.key,headers['x-gm-run']);
 now+=61*60000;
 assert.equal((await start()).code,401);
 await login();
 for(let i=0;i<16;i++){now+=30*60000;assert.ok((await send('/gm-admin-auth/status')).data.authenticated)}
 now+=1000;
 assert.equal((await start()).code,401);
 delete headers.cookie;
 const cursor={priority:1,lang:'en',filters:['missing']};
 assert.equal((await step('next',{cursor})).code,200);
 assert.equal((await step('save',{lang:'en',filter:'missing',items:[item]})).data.saved,1);
 assert.equal((await step('next',{cursor:{...cursor,filters:['offline']}})).code,403);
 headers.origin='https://other.test';
 assert.equal((await step('finish')).code,403);
 headers.origin='https://example.test';
 await step('finish');
 assert.equal((await step('next',{cursor})).code,403);
});

test('browser sends password only at approval and omits admin cookie on every continuation',async()=>{
 const calls=[];
 const ctx={AbortSignal,window:{GMBuilderAskAdminPassword:async()=>'fixture'},
   fetch:async(url,opts)=>{calls.push({url,opts});return {ok:true,json:async()=>({ok:true,token:'test-ticket'})}}};
 require('node:vm').runInNewContext(require('node:fs').readFileSync(require.resolve('../public/builder/GM_BUILDER_RUN.js'),'utf8'),ctx);
 const run={token:await ctx.beginBuilderRun({type:'export',tables:['products']})};
 await ctx.workRequest(run.token,'csv',{table:'products'});
 ctx.finishBuilderRun(run);
 assert.equal(run.token,null);
 assert.equal(calls[0].opts.headers['x-gm-builder-admin-password'],'fixture');
 for(const {opts,url} of calls.slice(1)){
   assert.equal(opts.credentials,'omit');
   assert.equal(opts.headers['x-gm-run'],'test-ticket');
   assert.ok(!url.includes('test-ticket'));
   assert.ok(!JSON.stringify(opts).includes('fixture'));
 }
});

test('24-language click uses one prompt, one approval and distinct scoped runs, cancel starts none',async()=>{
 const vm=require('node:vm'),fs=require('node:fs');
 const status={},requests=[],finished=[],jobs=[];
 let prompts=0,starts=0,cancel=false,continuous=0;
 const ctx={AbortSignal,navigator:{locks:{request:async(name,opts,f)=>f({})}},console,
   document:{getElementById:()=>status,querySelectorAll:()=>[{value:'missing'}]},
   window:{addEventListener(){},GMBuilderAskAdminPassword:async()=>{prompts++;return cancel?null:'fixture'}},
   fetch:async(url,opts)=>{
     if(url.endsWith('/start')){
       starts++;
       const body=JSON.parse(opts.body);
       if(body.type==='continuous')return {ok:true,json:async()=>({ok:true,token:'continuous-ticket'})};
       assert.equal(body.type,'product-group');
       assert.equal(opts.headers['x-gm-builder-admin-password'],'fixture');
       const pool={query:async(sql,args)=>{
         if(sql.startsWith('INSERT'))for(let i=1;i<args.length;i+=2)jobs.push(JSON.parse(args[i]));
       }};
       const res={ok:true,set(){},json(data){this.data=data}};
       await runs.start({body,app:{locals:{pool}}},res);
       return {ok:true,json:async()=>res.data};
     }
     const key=opts.headers['x-gm-run'];
     if(url.endsWith('/finish'))finished.push(key);
     else if(url.endsWith('/next'))requests.push(key);
     else throw Error(url);
     return {ok:true,status:200,json:async()=>({ok:true,done:true,items:[]})};
   }};
 vm.createContext(ctx);
 for(const file of ['RUN','RUNTIME_CONFIG']){
   vm.runInContext(fs.readFileSync(require.resolve('../public/builder/GM_BUILDER_'+file+'.js'),'utf8'),ctx);
 }
 vm.runInContext('loadProductFillProgress=async()=>{};readPcProductCursor=()=>({});checkpointPcProductCursor=()=>{};',ctx);
 const rows=new Map(langs.map(lang=>[lang,{status:{},start:{},stop:{},message:{},first:{},updateAllButtons(){}}]));
 const click=()=>ctx.startAllProductLanguages(rows,()=>{});
 await Promise.all([click(),click()]);
 assert.equal(prompts,1);assert.equal(starts,1);
 assert.deepEqual(jobs.map(j=>j.lang),langs);
 assert.equal(new Set(requests).size,24,JSON.stringify([...rows.values()][0]));
 assert.deepEqual(finished.sort(),requests.sort());
 cancel=true;await click();assert.equal(prompts,2);assert.equal(starts,1);
 cancel=false;
 ctx.pcAutoLoop=async run=>{assert.equal(run.token,'continuous-ticket');continuous++;run.stopping=true};
 await ctx.requestProductFillManual('auto');
 assert.equal(prompts,2);assert.equal(starts,2);assert.equal(continuous,1);
 assert.equal(finished.at(-1),'continuous-ticket');
 assert.equal(require('../routes/builder/admin_reauth').protectedOperation({method:'POST',path:gatePath,body:{type:'product-group'}}),true);
});

test('missing run table and approval timeout stop before translation with distinct messages',async()=>{
 const vm=require('node:vm'),fs=require('node:fs');
 const context={AbortSignal,window:{GMBuilderAskAdminPassword:async()=>'fixture'}};
 vm.runInNewContext(fs.readFileSync(require.resolve('../public/builder/GM_BUILDER_RUN.js'),'utf8'),context);
 const group={type:'product-group',langs,filters:['missing']};
 const pool={query:async()=>{throw Object.assign(Error('missing'),{code:'42P01'})}};
 const res={set(){},status(n){this.code=n;return this},json(body){this.data=body}};
 await runs.start({body:group,app:{locals:{pool}}},res);
 assert.equal(res.code,409);
 context.fetch=async()=>({ok:false,status:res.code,json:async()=>res.data});
 await assert.rejects(context.beginBuilderRun(group),/156/);
 context.fetch=async()=>{throw Object.assign(Error('signal timed out'),{name:'TimeoutError'})};
 await assert.rejects(context.beginBuilderRun(group),/30초/);
});

test('builder load starts both workers once, other tabs stay idle and stops are independent',async t=>{
 const vm=require('node:vm'),fs=require('node:fs');
 const {protectedOperation}=require('../routes/builder/admin_reauth');
 const locks=new Set(),requests=[],finished=[];
 const tick=()=>new Promise(resolve=>setImmediate(resolve));
 const open=()=>{
   const events=[],elements={};
   const get=id=>elements[id]??={value:'10',reportValidity:()=>true,addEventListener(type,fn){this[type]=fn}};
   const ctx=vm.createContext({
     AbortSignal,AbortController,crypto:require('node:crypto'),console,setInterval,clearInterval,setTimeout,clearTimeout,
     window:{addEventListener(type,fn,opts){if(type==='DOMContentLoaded'&&opts?.once)events.push(fn)}},
     document:{getElementById:get,addEventListener(type,fn){this[type]=fn}},navigator:{locks:{
       async query(){return {held:Array.from(locks,name=>({name}))}},
       async request(name,opts,callback){
       if(locks.has(name))return callback(null);
       locks.add(name);try{return await callback({})}finally{locks.delete(name)}
     }}},
     fetch:async(url,opts)=>{
       const body=JSON.parse(opts.body);
       if(url===gatePath){
         assert.equal(protectedOperation({method:'POST',path:url,body}),false);
         assert.ok(!opts.headers['x-gm-builder-admin-password']);
         requests.push(body);
         return {ok:true,json:async()=>({ok:true,token:body.type})};
       }
       if(url.endsWith('/claim'))return new Promise((_,reject)=>opts.signal.addEventListener('abort',()=>reject(Error('stopped'))));
       if(url.endsWith('/finish'))finished.push(opts.headers['x-gm-run']);
       return {ok:true,json:async()=>({ok:true})};
     }
   });
   for(const file of ['RUN','RUNTIME_CONFIG'])vm.runInContext(fs.readFileSync(require.resolve('../public/builder/GM_BUILDER_'+file+'.js'),'utf8'),ctx);
   ctx.readPcProductCursor=()=>({});
   ctx.loadProductFillProgress=async()=>{};
   ctx.pcAutoLoop=run=>ctx.pcAutoPause(run,30000);
   ctx.setInterval=(fn,ms)=>ms===5000||ms===2000&&fn.name==='refresh'?0:setInterval(fn,ms);
   events.forEach(fn=>fn());
   const stopAuto=()=>ctx.requestProductFillManual('stopContinuous');
   const stopDynamic=()=>get('gmDynamicStop').click();
   t.after(()=>{stopAuto();stopDynamic()});
   return {get,stopAuto,stopDynamic,ctx};
 };
 const first=open();await tick();
 const second=open();await tick();
 assert.deepEqual(requests.map(r=>r.type).sort(),['continuous','dynamic']);
 assert.deepEqual(requests.find(r=>r.type==='continuous').filters,['missing']);
 assert.equal(requests.find(r=>r.type==='dynamic').count,10);
 assert.match(second.get('gmDynamicStatus').textContent,/다른 빌더 탭/);
 assert.match(second.get('gmProductOtherTab').textContent,/다른 빌더 탭/);
 for(const id of ['gmProductFillContinuous','gmProductFillManualStart','gmProductFillSecondaryStart','gmDynamicStart'])
   assert.equal(second.get(id).disabled,true,id);
 assert.equal(first.get('gmProductFillContinuousStop').disabled,false);
 await first.ctx.requestProductFillManual('stop');await tick();
 assert.equal(finished.length,0);
 await first.stopAuto();await tick();
 assert.deepEqual(finished,['continuous']);
 await second.ctx.document.visibilitychange();
 assert.equal(second.get('gmProductFillContinuous').disabled,false);
 assert.equal(second.get('gmProductOtherTab').textContent,'');
 assert.equal(second.get('gmDynamicStart').disabled,true);
 assert.equal(first.get('gmProductFillContinuousStop').disabled,true);
 assert.equal(first.get('gmDynamicStart').disabled,true);
 first.stopDynamic();await tick();
 assert.deepEqual(finished,['continuous','dynamic']);
 await second.ctx.document.visibilitychange();
 assert.equal(second.get('gmDynamicStart').disabled,false);
 assert.equal(second.get('gmDynamicStatus').textContent,'');
 assert.equal(locks.size,0);
 assert.equal(requests.length,2);
});

test('continuous supervisor reclaims an idle tab, honors cooldown, logout retry delay and manual pause',async()=>{
 const vm=require('node:vm'),fs=require('node:fs'),els={},store=new Map();
 let now=1000, attempts=0, busy=true;
 const tick=()=>new Promise(r=>setImmediate(r));
 const ctx=vm.createContext({window:{addEventListener(){},localStorage:{getItem:k=>store.get(k),setItem:(k,v)=>store.set(k,v),removeItem:k=>store.delete(k)}},
   navigator:{locks:{request:(name,opt,cb)=>cb(busy?null:{})}},document:{getElementById:id=>els[id]??={},addEventListener(){}},
   Date:{now:()=>now},setInterval(){},setTimeout(){},clearTimeout(){},console});
 vm.runInContext(fs.readFileSync(require.resolve('../public/builder/GM_BUILDER_RUNTIME_CONFIG.js'),'utf8'),ctx);
 ctx.readPcProductCursor=()=>({});ctx.loadProductFillProgress=async()=>{};ctx.finishBuilderRun=()=>{};
 ctx.beginBuilderRun=async()=>{if(++attempts===1)throw Object.assign(Error('expired'),{status:403});return 'valid'};
 ctx.pcAutoLoop=async run=>{run.stopping=true;};
 ctx.continuousRetry();await tick();assert.equal(attempts,0);
 busy=false;ctx.continuousRetry();ctx.continuousRetry();await tick();assert.equal(attempts,1);
 now+=29999;ctx.continuousRetry();await tick();assert.equal(attempts,1);
 now++;ctx.continuousRetry();await tick();assert.equal(attempts,2);
 ctx.holdGoogleRequests();now+=299999;ctx.continuousRetry();await tick();assert.equal(attempts,2);
 now++;ctx.continuousRetry();await tick();assert.equal(attempts,3);
 await ctx.requestProductFillManual('stopContinuous');now+=60000;ctx.continuousRetry();await tick();assert.equal(attempts,3);
});
