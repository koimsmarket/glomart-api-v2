'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path');
const src=fs.readFileSync(path.join(__dirname,'../public/builder/GM_BUILDER_RUNTIME_CONFIG.js'),'utf8');
const {save}=require('../services/product/i18n_upload');
function harness({failAgain=false,stale=false}={}){
 const code=src.slice(src.indexOf('function pcRetryKey'),src.indexOf('let pcGoogleTranslationHalted'));
 const logs=[],run={lang:'en',unconfirmed:0,saved:0,skipped:0,batches:0,rejected:0};
 const item=i=>({type:'PRODUCT',mall_code:'CPKR',code:String(i),source_text:'문구'+i,missing:['en']});
 const page={items:Array.from({length:40},(_,i)=>item(i)),languages:['en'],filter:'missing',cursor:{missingCutoff:'2026-12-19 12:00:00'}};
 const translator={
   batches:xs=>[xs.map(x=>({text:x.source_text,items:[x]}))],
   async translate(xs){
    logs.push(['google',xs.length]);
    return xs.map((x,i)=>(failAgain||logs.length===1&&i<15)?'':'translated');
   }
 };
 async function request(action,body){
   if(action==='next'){
     logs.push(['refresh',body.cursor.lang]);
     assert.equal(body.cursor.missingCutoff,page.cursor.missingCutoff);
     return {...page,items:stale?[item(55)]:page.items};
   }
   assert.equal(action,'save');
   logs.push(['save',body.items.length]);
   return {saved:body.items.length};
 }
 const api=new Function('pcProductRequest','productPcTranslation','retrySinglePcOperation','productFillLangNames',code+';return {translatePcProductBatch,drainPcRetries}')(request,translator,fn=>fn(),{});
 return {logs,run,main:()=>api.translatePcProductBatch(page,run,{}, {lang:'en'}),drain:()=>api.drainPcRetries(run,{})};
}
test('save usable results before fetching retry page; retry only missing in a single request',async()=>{
 const h=harness();await h.main();assert.equal(h.run.saved,25);assert.equal(h.run.unconfirmed,15);
 await h.drain();assert.equal(h.run.saved,40);assert.equal(h.run.unconfirmed,0);
 assert.deepEqual(h.logs,[['google',40],['save',25],['refresh','en'],['google',15],['save',15]]);
});
test('no replay against newly assigned unrelated rows or after stop',async()=>{
 const h=harness({stale:true});await h.main();await h.drain();assert.equal(h.logs.length,3);assert.equal(h.run.saved,25);
 const b=harness();await b.main();b.run.stopping=true;await b.drain();assert.equal(b.logs.length,2);
});
test('persistent misses stay unconfirmed and do not loop',async()=>{
 const h=harness({failAgain:true});await h.main();await h.drain();assert.equal(h.run.unconfirmed,40);assert.equal(h.logs.length,3);assert.equal(h.run.deferredPages,0);
});
function mockDb(exists){
 const log=[];
 const row={ko:'현미',source_lang:'ko',translation_source:{},translation_engines:{}};
 const db={log,release(){},connect:async()=>db,async query(q){
   log.push(q);
   if(q.includes('FOR SHARE'))return {rows:[{product_name:'현미'}]};
   if(q.includes('FOR UPDATE'))return {rows:exists?[row]:[]};
   if(q.includes('INSERT INTO')){if(exists)return {rows:[]};exists=true;row.en='Brown rice';row.translation_engines.en='G';row.translation_source.__original_en='현미';return {rows:[{product_id:'id'}]};}
   return {rows:[]};
 }};
 return db;
}
const input={mall_code:'CPKR',type:'PRODUCT',code:'id',source_text:'현미',known_mask:0,translations:[{lang:'en',text:'Brown rice',source:'ON',engine:'G'}]};
test('locked existing row: one read, no insert, original check and transaction preserved',async()=>{
 const db=mockDb(true);const r=await save(db,input,{acceptExisting:()=>true,onlyMissing:true});
 assert.equal(r.changed,1);assert.equal(db.log.filter(q=>q.includes('FOR UPDATE')).length,1);
 assert(!db.log.some(q=>q.includes('INSERT INTO')));assert.equal(db.log.at(-1),'COMMIT');
 assert(db.log.some(q=>q.includes('pg_advisory_xact_lock')));
});
test('new row still inserts; changed original rolls back; wrong filter skips',async()=>{
 const db=mockDb(false);assert.equal((await save(db,input,{acceptExisting:()=>true})).changed,1);
 assert.equal(db.log.filter(q=>q.includes('INSERT INTO')).length,1);
 const bad=mockDb(true);await assert.rejects(save(bad,{...input,source_text:'다른 이름'}),/SOURCE_TEXT_MISMATCH/);assert.equal(bad.log.at(-1),'ROLLBACK');
 const skip=mockDb(true);assert.equal((await save(skip,input,{acceptExisting:()=>false})).changed,0);
 assert(!skip.log.some(q=>q.startsWith('UPDATE')));
});

test('option mapping is still checked before reuse of locked row',async()=>{
 const db=mockDb(true),query=db.query;
 db.query=async(q,v)=>{
   if(q.includes('FOR SHARE'))return {rows:[{option_display_name:'현미'}]};
   if(q.includes('SELECT product_id,vendor_item_id'))return {rows:[{product_id:'42',vendor_item_id:'90'}]};
   if(q.includes('COUNT(*)'))return {rows:[{n:1}]};
   if(q.includes('FOR UPDATE'))assert.equal(v[1],'42_90');
   return query(q,v);
 };
 const r=await save(db,{...input,type:'OPTION'},{acceptExisting:()=>true,onlyMissing:true});
 assert.equal(r.changed,1);assert.equal(db.log.filter(q=>q.includes('FOR UPDATE')).length,1);
});
test('Google 429 stops pending requests across languages',async()=>{
 let calls=0;
 const code=src.slice(src.indexOf('const productPcTranslation='),src.indexOf('async function pcProductRequest'));
 const api=new Function('fetch','productFillLangNames','document','let pcGoogleTranslationHalted=false;const pcProductLanguageRuns=new Map();let pcProductRun,pcGoogleResumeAt;'+src.slice(src.indexOf('function holdGoogleRequests()'),src.indexOf('function readGoogleCooldown()'))+code+';return productPcTranslation;')(async()=>{calls++;return {ok:false,status:429}},{},{querySelectorAll:()=>[]});
 const result=await Promise.allSettled(['en','vi','ja'].map(lang=>api.translate([{text:'현미'}],lang)));
 assert.equal(calls,1);assert(result.every(r=>r.status==='rejected'&&r.reason.status===429));
});

test('gap controls default to zero, persist tenths, update a waiting queue and serialize requests',async()=>{
 const code=src.slice(src.indexOf('const productPcTranslation='),src.indexOf('async function pcProductRequest'));
 const saved=new Map(),storage={getItem:k=>saved.get(k),setItem:(k,v)=>saved.set(k,v)};
 const make=()=>{
  const controls=[0,1].map(()=>({addEventListener(name,fn){this[name]=fn;}}));
  const doc={querySelectorAll:s=>s==='[data-gm-google-gap]'?controls:[]};
  const api=new Function('document','localStorage','window','let pcGoogleTranslationHalted=false;'+code+';return productPcTranslation;')(doc,storage,{addEventListener(){}});
  api.bindGap();return {api,controls};
 };
 const {api,controls:[a,b]}=make();
 assert.equal(a.value,'0');assert.equal([...saved.values()][0],'0');
 a.value='1.2';a.change();assert.equal(b.value,'1.2');assert.equal(make().controls[0].value,'1.2');
 for(const bad of ['-1','0.15','']){b.value=bad;b.change();assert.equal(b.value,'1.2');}
 const order=[];let release;
 const first=api.enqueue(()=>new Promise(resolve=>{order.push(1);release=resolve}));
 const second=api.enqueue(()=>order.push(2));
 await Promise.resolve();assert.deepEqual(order,[1]);release();await first;
 await new Promise(r=>setImmediate(r));assert.deepEqual(order,[1]);
 b.value='0';b.change();await Promise.resolve();assert.deepEqual(order,[1,2]);await second;
 assert.equal(a.value,'0');assert.equal(make().controls[1].value,'0');
 let finish;
 const third=api.enqueue(()=>new Promise(resolve=>{finish=resolve}));
 const fourth=api.enqueue(()=>order.push(4));
 await new Promise(r=>setImmediate(r));assert.deepEqual(order,[1,2]);
 finish();await Promise.all([third,fourth]);assert.deepEqual(order,[1,2,4]);
});
