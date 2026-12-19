'use strict';
// Run from repo root. Uses synthetic Korean phrases only. No production database writes.
const fs=require('node:fs'),assert=require('node:assert/strict');
const filename='public/builder/GM_BUILDER_RUNTIME_CONFIG.js';
const current=fs.readFileSync(filename,'utf8');
const old=fs.readFileSync(process.argv[2],'utf8');
const products=['유기농 현미','찰보리쌀','고소한 참기름','볶음 참깨','국산 들기름','구운 김','자른 미역','마른 다시마','강원도 감자','고구마','신선한 양파','깐 마늘','배추김치','고춧가루','김치 만두','냉동 새우','손질 고등어','닭가슴살','통밀 식빵','제주 감귤','복숭아','딸기 잼','과일 주스','꿀차','녹차','대추차','수건','세탁 세제','주방 세제','두루마리 화장지','비누','치약','칫솔','면 장갑','물티슈','종이컵','주방 수건','곰탕','콩나물','두부'];
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
let last=0;
async function measure(src,version,loss){
 const part=(a,b)=>{const i=src.indexOf(a),j=src.indexOf(b,i);assert(i>=0&&j>i);return src.slice(i,j)};
 const body=part('const productPcTranslation=','async function pcProductRequest')+
 part('async function retrySinglePcOperation','let pcGoogleTranslationHalted=false;');
 const run={lang:'en',unconfirmed:0,saved:0,skipped:0,batches:0,rejected:0};
 let calls=0,reloads=0,first,seen=new Set(),pages=[],log=[],issued=new Set();
 const t=performance.now(),elapsed=()=>Math.round(performance.now()-t);
 const request=async(action,b)=>{
   if(action==='next'){
    reloads++;
    const page=pages[b.cursor.slot];
    issued=new Set(page.items.map(x=>x.code));return page;
   }
   assert.equal(action,'save');
   for(const i of b.items){
    assert(issued.has(i.code)&&!seen.has(i.code)&&i.text.trim());seen.add(i.code);
   }
   first??=elapsed();log.push(b.items.length);return {saved:b.items.length};
 };
 async function live(url,options){
   assert.equal(new URL(url).hostname,'translate.googleapis.com');
   if(++calls>12)throw Object.assign(Error('unexpected response count'),{noRetry:true});
   const r=await fetch(url,options);
   last=performance.now();
   if(!r.ok)throw Object.assign(Error('HTTP '+r.status),{noRetry:true});
   return r;
 }
 const make=new Function('fetch','pcProductRequest','productFillLangNames','pcProductFetchError',
 'let pcGoogleTranslationHalted=false;const pcProductLanguageRuns=new Map();let pcProductRun;'+body+
 'return {translatePcProductBatch,productPcTranslation,drain:typeof drainPcRetries==="function"?drainPcRetries:null}');
 const api=make(live,request,{en:'English'},e=>Object.assign(e,{noRetry:true}));
 const original=api.productPcTranslation.translate;
 let injected=0;
 api.productPcTranslation.translate=async(...args)=>{
   const result=await original(...args);
   if(calls===1&&loss){
    assert.equal(result.filter(Boolean).length,result.length);
    for(let i=0;i<loss;i++){result[i]='';injected++}
   }
   return result;
 };
 for(let slot=0;slot<2;slot++){
  const page={languages:['en'],priority:1,filter:'missing',items:products.map((p,i)=>({type:'PRODUCT',mall_code:'CPKR',code:slot+'-'+i,source_text:p+(slot?' 대용량':' 소포장'),missing:['en']}))};
  pages.push(page);issued=new Set(page.items.map(x=>x.code));
  await api.translatePcProductBatch(page,run,{}, {slot,priority:1,lang:'en',filters:['missing']});
 }
 if(api.drain)await api.drain(run,{});
 console.log(JSON.stringify({version,injected,calls,reloads,firstMs:first,totalMs:elapsed(),saved:seen.size,log,unconfirmed:run.unconfirmed}));
 assert.equal(seen.size,80);
}
async function allLanguages(src,version){
 const langs='en zh vi ja tw th uz ne km id tl mn my kk si ru bn ur lo hi tr fa es fr'.split(' ');
 let calls=0,first,success=0;
 const t=performance.now(),rows=new Set(),elapsed=()=>Math.round(performance.now()-t);
 const extract=(a,b)=>src.slice(src.indexOf(a),src.indexOf(b,src.indexOf(a)));
 const make=new Function('fetch','pcProductRequest','productFillLangNames','pcProductFetchError',
  'let pcGoogleTranslationHalted=false;const pcProductLanguageRuns=new Map();let pcProductRun;const document={querySelectorAll:()=>[]};'+
  extract('const productPcTranslation=','async function pcProductRequest')+
  extract('async function retrySinglePcOperation','let pcGoogleTranslationHalted=false;')+
  'return {translatePcProductBatch,drain:typeof drainPcRetries==="function"?drainPcRetries:null}');
 const page=lang=>({languages:[lang],priority:1,filter:'missing',items:products.map((p,i)=>({type:'PRODUCT',mall_code:'CPKR',code:String(i),source_text:p+' 소포장',missing:[lang]}))});
 async function save(action,b){
   if(action==='next')return page(b.cursor.lang);
   assert.equal(action,'save');
   for(const i of b.items){
     const k=b.lang+'-'+i.code;
     assert(!rows.has(k)&&i.text.trim());rows.add(k);
   }
   first??=elapsed();return {saved:b.items.length};
 }
 const api=make(async(url,opts)=>{
   assert.equal(new URL(url).hostname,'translate.googleapis.com');
   if(++calls>60)throw Object.assign(Error('safety cap'),{noRetry:true});
   const result=await fetch(url,opts);last=performance.now();return result;
 },save,{},e=>Object.assign(e,{noRetry:true}));
 await Promise.all(langs.map(async lang=>{
   const run={lang,unconfirmed:0,saved:0,skipped:0,batches:0,rejected:0};
   await api.translatePcProductBatch(page(lang),run,{}, {lang,filters:['missing']});
   if(api.drain)await api.drain(run,{});
   if(run.saved===products.length)success++;else console.log({version,lang,saved:run.saved});
 }));
 console.log(JSON.stringify({version,langs:success,saved:rows.size,calls,first,totalMs:elapsed()}));
}
(async()=>{
 if(process.argv.includes('--all')){
  await allLanguages(current,'after');if(!process.argv.includes('--after-only')){await sleep(2500);await allLanguages(old,'before');}return;
 }
 for(const loss of [0,5]){
  const order=[[old,'before'],[current,'after']];
  for(const [src,name] of (process.argv.includes('--reverse')?order.reverse():order)){
   await sleep(Math.max(0,last+2100-performance.now()));
   await measure(src,name,loss);
  }
 }
})().catch(e=>{console.error(e.message);process.exitCode=1});
