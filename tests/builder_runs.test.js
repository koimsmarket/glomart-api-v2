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
