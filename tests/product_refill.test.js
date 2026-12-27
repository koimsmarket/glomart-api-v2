'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const fill=require('../services/product/i18n_fill');
const scan=require('../services/product/i18n_missing_scan');
const src=fs.readFileSync(require.resolve('../public/builder/GM_BUILDER_RUNTIME_CONFIG.js'),'utf8');
const batches=new Function(src.slice(src.indexOf('const productPcTranslation='),src.indexOf('async function pcProductRequest'))+';return productPcTranslation.batches')();
const stamp='2026-12-20 08:00:00';
function fixture(texts){
  const data=texts.map((source_text,i)=>({type:'OPTION',mall_code:'ALKR',registered_at:stamp,
    source_id:String(i+1),code:String(i+1),source_text}));
  const saved=new Set(),after=[];
  return {saved,after,async query(sql,args){
    if(sql.includes('FROM gm_detail_block_translation'))return {rows:[]};
    if(sql.includes('clock_timestamp'))return {rows:[{last_full:stamp,cutoff:stamp}]};
    const [lang,cutoff,,,,last,limit,source]=args;
    assert.equal(cutoff,stamp);
    assert.ok(sql.includes('t.product_id=q.translation_code')&&sql.includes('t.pi_vi=q.translation_code'));
    assert.equal(sql.split('t."'+lang+'"').length,3);
    after.push(+last);
    assert.ok(sql.indexOf('LIMIT $7')<sql.indexOf('gm_product_translation'));
    assert.ok([100,400].includes(limit));
    return {rows:data.slice(+last,+last+limit).map(r=>({...r,needed:!saved.has(r.code)&&
      (!source||(source==='en'?/^[ -~]+$/.test(r.source_text):/[가-힣]/.test(r.source_text)))}))};
  }};
}
const start={priority:1,lang:'en',filters:['missing'],fillPhrases:true};
test('7 unique phrases + 93 from next page, 7 remaining, all 200 saves scoped to 100',async()=>{
  const db=fixture(Array.from({length:200},(_,i)=>'값'+(i<100?i%7:i)));
  const page=await fill.nextPc(db,start);
  assert.equal(page.items.length,193);
  assert.deepEqual(db.after,[0]);
  assert.deepEqual(batches(page.items,'en').map(x=>x.length),[100]);
  const saved=[],run={saved:0,skipped:0,rejected:0,unconfirmed:0};
  const translate=new Function('pcProductRequest','productPcTranslation','retrySinglePcOperation','productFillLangNames',
    src.slice(src.indexOf('function pcRetryKey'),src.indexOf('let pcGoogleTranslationHalted'))+';return translatePcProductBatch')(
      async(action,{items})=>{assert.equal(action,'save');saved.push(items);return {saved:items.length}},
      {batches,translate:async g=>g.map(p=>'ok'+p.text)},f=>f(),{});
  await translate(page,run,{},start);
  assert.deepEqual(saved.map(x=>x.length),[100,93]);
  assert.equal(run.saved,193);
  const tail=await fill.nextPc(db,{...page.cursor,fillPhrases:true});
  assert.deepEqual(tail.items.map(x=>x.code),['194','195','196','197','198','199','200']);
  assert.equal(tail.batchReason,'end');
  assert.equal((await fill.nextPc(db,{...tail.cursor,fillPhrases:true})).done,true);
});
test('live values excluded before refilling and changing source language',async()=>{
  const db=fixture(['abc',...Array.from({length:105},(_,i)=>'문구'+i)]);
  db.saved.add('2');db.saved.add('3');
  const page=await fill.nextPc(db,{...start,lang:'uz'});
  assert.equal(page.items.length,100);
  assert.equal(page.items[0].code,'4');
  const tail=await fill.nextPc(db,{...page.cursor,fillPhrases:true});
  assert.equal(tail.items.length,3);
  const en=await fill.nextPc(db,{...tail.cursor,fillPhrases:true});
  assert.equal(en.cursor.missingSource,'en');
  assert.equal(en.items[0].code,'1');
});
test('reserved tags and oversized text stay visible but do not consume translation slots',async()=>{
  const db=fixture(['GM2026: 상품','가'.repeat(1500),...Array.from({length:100},(_,i)=>'상품'+i)]);
  const page=await fill.nextPc(db,{...start,packChars:true,gmTags:true},[]);
  assert.equal(page.items.length,102);
  assert.deepEqual(batches(page.items,'en').map(x=>x.length),[100]);
});
test('length split preserves next record, old clients retain 100 row limit',async()=>{
  const db=fixture(Array.from({length:120},(_,i)=>'가'.repeat(150)+i));
  const first=await fill.nextPc(db,start);
  assert.equal(first.batchReason,'length');
  assert.equal(batches(first.items,'en').length,1);
  const next=await fill.nextPc(db,{...first.cursor,fillPhrases:true});
  assert.equal(+next.items[0].code,first.items.length+1);
  assert.equal((await fill.nextPc(db,{...start,fillPhrases:false})).items.length,100);
  await assert.rejects(scan.nextMissing(db,'invalid',null,stamp),/INVALID_LANGUAGE/);
});
test('empty stale windows advance; no unbounded search or false completion',async()=>{
  const db=fixture(Array.from({length:1300},(_,i)=>'항목'+i));
  for(let n=1;n<=1200;n++)db.saved.add(String(n));
  const page=await fill.nextPc(db,start);
  assert.equal(page.done,false);
  assert.equal(page.scanning,true);
  assert.equal(page.cursor.missingPosition[3],'1200');
  assert.deepEqual(db.after,[0,400,800]);
  const next=await fill.nextPc(db,{...page.cursor,fillPhrases:true});
  assert.equal(next.items[0].code,'1201');
  assert.equal(next.items.length,100);
});
test('save response counts only committed changes, excluding an existing translation',async()=>{
  const db={connect:async()=>db,release(){},async query(sql,args){
    if(sql.includes('FOR SHARE'))return {rows:[{product_name:'현미'}]};
    if(sql.includes('FOR UPDATE'))return {rows:[{ko:'현미',source_lang:'ko',en:args[1]==='old'?'rice':null}]};
    if(sql.includes('INSERT INTO gm_runtime_config')){
      assert.equal(args[2],1);assert.equal(args[4],1);assert.equal(args[6],0);
      return {rows:[{completed:'1201',updated_at:stamp}]};
    }
    return {rows:[]};
  }};
  const result=await fill.savePc(db,{lang:'en',filter:'missing',items:['new','old'].map(code=>({
    type:'PRODUCT',mall_code:'CPKR',code,source_text:'현미',text:'Brown rice'
  }))});
  assert.equal(result.saved,1);assert.equal(result.skipped,1);
  assert.equal(result.completed,'1201');assert.equal(result.activityAt,stamp);
  assert.deepEqual(result.byType,{PRODUCT:1,OPTION:0,DETAIL:0});
});
test('24 lookups share 3 slots and release them after failure or stop',async()=>{
  const lookup=new Function(src.slice(src.indexOf('let productLookups='),src.indexOf('async function sendProductRequest'))+';return withProductLookup')();
  let active=0,peak=0,called=0;
  const results=await Promise.allSettled(Array.from({length:24},(_,i)=>lookup({stopping:i===7,saved:0},{},async()=>{
    called++;peak=Math.max(peak,++active);await new Promise(r=>setImmediate(r));active--;
    if(i===1)throw Error('test');
    return i;
  })));
  assert.equal(peak,3);assert.equal(called,23);
  assert.equal(results[1].status,'rejected');assert.equal(results[7].value,null);
  assert.equal(results[23].value,23);
});
test('save ACK updates visible totals, refresh, product and option separately; poll never counts twice',()=>{
  const cells=Array.from({length:12},()=>({})),els={};
  const doc={getElementById:k=>els[k]??={},querySelector:()=>({querySelectorAll:()=>cells})};
  const {showProductSave:save,reconcileShownCounts:poll,shownCounts:rows}=new Function('document',
    src.slice(src.indexOf('let productSaveVersion='),src.indexOf('async function loadProductFillProgress'))+
    ';return {showProductSave,reconcileShownCounts,shownCounts}')(doc);
  const baseline={lang:'en',translatedProducts:100,translatedOptions:80,products:40,options:30,refreshProducts:10,refreshOptions:2};
  poll([baseline],{});
  save({lang:'en',filter:'missing'},{saved:7,completed:'1200',byType:{PRODUCT:5,OPTION:2}});
  assert.deepEqual(cells.slice(4,10).map(c=>c.textContent),['105','82','35','28','10','2']);
  save({lang:'en',filter:'refresh'},{saved:2,completed:'1193',byType:{PRODUCT:2,OPTION:0}});
  assert.match(els.gmProductFillActivity.textContent,/1,200/);
  assert.equal(cells[8].textContent,'8');
  poll([baseline],{saved_pending:true});
  assert.equal(rows.get('en').translatedProducts,107);
  poll([{...baseline,products:35,translatedProducts:105}],{saved_pending:true});
  assert.equal(rows.get('en').translatedProducts,107);
  const final={...baseline,products:35,translatedProducts:107,options:28,translatedOptions:82,refreshProducts:8};
  poll([final],{saved_pending:false});
  assert.deepEqual(rows.get('en'),final);
});
test('rolling rate expires only successful saves outside the last minute',()=>{
  const rate=new Function(src.slice(src.indexOf('const recentProductSaves='),src.indexOf('const shownCounts='))+';return recentProductRate')();
  rate(7,0);assert.match(rate(93,30000),/100건$/);
  assert.match(rate(0,60000),/93건$/);
  assert.match(rate(0,90000),/ 0건$/);
});
test('incremental scan reserves recent saves and drains oldest with one indexed lookup per changed key',async()=>{
  const log=[];
  const db={release(){},async query(sql,values){
    log.push({sql,values});
    if(sql.includes('pg_try_advisory_lock'))return {rows:[{won:true}]};
    if(sql.includes('AS due'))return {rows:[{last_full:stamp,enabled:true,due:true}]};
    if(sql.startsWith('SELECT 1'))return {rows:[{}]};
    if(sql.includes('WITH work'))return {rows:Array.from({length:1000},()=>({kind:'PRODUCT',mall:'ALKR',key:'abc'}))};
    if(sql.includes('SELECT total FROM'))return {rows:[{total:2}]};
    if(sql.includes('SELECT * FROM public.gm_builder_missing_counts'))return {rows:[{lang:'en',product_translated:2,product_missing:0,product_refresh:0,option_translated:0,option_missing:0,option_refresh:0}]};
    return {rows:[]};
  }};
  const backlog=await scan.run({connect:async()=>db},fill.scanJobs,['en']);
  assert.equal(backlog,true);
  const events=log.find(q=>q.sql.includes('WITH work'));
  assert.deepEqual(events.values,[true,750,250]);
  assert.match(events.sql,/WHERE saved ORDER BY id DESC/);
  const cursor=log.find(q=>q.sql.includes('DECLARE gm_source'));
  assert.match(cursor.sql,/LEFT JOIN LATERAL/);
  assert.match(cursor.sql,/t.product_id=src.key LIMIT 1/);
  assert.deepEqual(cursor.values,['ALKR',['abc']]);
  assert.ok(log.some(q=>q.sql==='COMMIT'));
});
const runs=require('../routes/builder/runs');
async function simulateRequests(texts,stale,overlap=false){
  let ahead=null,prepared=0;
  const db=fixture(texts);
  for(const n of stale)db.saved.add(String(n));
  const job=runs.scope({type:'product',priority:1,lang:'en',filters:['missing']},fill.scanLanguages);
  const log=[],sent=[],stored=[],sizes=[];
  let ticket=[];
  async function workRequest(token,action,b){
    runs.validate(job,action,b,ticket);
    if(action==='next'){
      const next=await runs.productPage(fill,db,job,b,ticket);
      ticket=JSON.parse(JSON.stringify(next.batch));
      if(next.result.continuation){
        log.push('carry '+next.result.phraseCount);
        assert.throws(()=>runs.validate(job,'save',{lang:'en',filter:'missing',items:[ticket.items[0]]},ticket),/DENIED/);
        await assert.rejects(runs.productPage(fill,db,job,{...b,continuation:'wrong'},ticket),/DENIED/);
      }
      return {ok:true,json:async()=>({ok:true,...next.result})};
    }
    sizes.push(b.items.length);
    stored.push(...b.items);
    return {ok:true,json:async()=>({ok:true,saved:b.items.length})};
  }
  async function transport(url){
    assert.ok(url.length<=12000);
    const text=new URL(url).searchParams.get('q');
    assert.ok(text.length<=4000);
    if(ahead){
      const result=await ahead;
      if(result.error)throw result.error;
      if(result.page.items.length){
        assert.ok(result.page.preparedGroups[0].length);
        prepared++;
      }
    }
    const parts=text.split('\n');
    log.push('send '+parts.length);sent.push(...parts);
    return {ok:true,json:async()=>[[[text]]]};
  }
  const code=src.slice(src.indexOf('const productPcTranslation='),src.indexOf('let pcGoogleTranslationHalted'));
  const api=new Function('workRequest','fetch','productFillLangNames','showProductSave',
    'let pcGoogleTranslationHalted=false;'+code+';return {pcProductRequest,translatePcProductBatch,prefetchPcBatch}')(workRequest,transport,{},()=>{});
  const run={token:'x',lang:'en',saved:0,skipped:0,rejected:0,unconfirmed:0},status={};
  let cursor=start;
  for(let i=0;i<30;i++){
    const page=ahead?(await ahead).page:await api.pcProductRequest('next',{cursor},run,status);
    if(page.done)return {log,sent,stored,run,prepared,sizes};
    if(overlap)ahead=api.prefetchPcBatch(page,run);
    await api.translatePcProductBatch(page,run,status,cursor);
    cursor=page.cursor;
  }
  throw Error('cursor did not finish');
}
test('actual request builder carries 5 across two sparse windows, sends 107 at EOF',async()=>{
  const texts=Array.from({length:1902},(_,i)=>'값'+i);
  const r=await simulateRequests(texts,Array.from({length:1795},(_,i)=>i+6));
  assert.deepEqual(r.log,['carry 5','carry 5','send 107']);
  assert.equal(r.run.saved,107);
  assert.equal(new Set(r.stored.map(item=>item.code)).size,107);
});
test('100 long phrases are split at the length limit and all are saved',async()=>{
  const r=await simulateRequests(Array.from({length:100},(_,i)=>'상품'.repeat(24)+i),[]);
  assert.equal(r.sent.length,100);assert.ok(r.log.length>1);
  assert.equal(r.run.saved,100);
});
test('2400 short phrases use character capacity above 100',async()=>{
  const r=await simulateRequests(Array.from({length:2400},(_,i)=>'옵션'+i),[],true);
  assert.equal(r.prepared,r.log.length-1);
  assert.equal(r.log.length,9);
  assert.ok(r.log.length<24&&r.log.slice(0,-1).every(v=>Number(v.split(' ')[1])>100));
  assert.equal(new Set(r.stored.map(item=>item.code)).size,2400);
  assert.equal(r.run.saved,2400);
});
test('only current and immediately preceding page are authorized during lookahead',async()=>{
  const job=runs.scope({type:'product',priority:1,lang:'en',filters:['missing']},fill.scanLanguages);
  const db=fixture(Array.from({length:3000},(_,i)=>'값'+i));
  const next=(cursor,ticket,continuation)=>runs.productPage(fill,db,job,
    {pack100:true,packChars:true,prefetch:!!ticket,cursor:{...cursor,fillPhrases:true},continuation},ticket);
  const first=await next(start);
  const a=first.result.items[0];
  const check=(ticket,...items)=>runs.validate(job,'save',{lang:'en',filter:'missing',items},ticket);
  const offset=Number(first.result.items.at(-1).code);
  for(let i=offset+5;i<offset+1100;i++)db.saved.add(String(i));
  const partial=await next(first.result.cursor,first.batch);
  assert.ok(partial.result.continuation);
  check(partial.batch,a);
  const second=await next(first.result.cursor,partial.batch,partial.result.continuation);
  const b=second.result.items[0];
  check(second.batch,a);check(second.batch,b);
  assert.throws(()=>check(second.batch,a,b),/DENIED/);
  const third=await next(second.result.cursor,second.batch);
  check(third.batch,b);
  assert.throws(()=>check(third.batch,a),/DENIED/);
});
test('101 results stay in one request and two balanced saves',async()=>{
  const r=await simulateRequests(Array.from({length:101},(_,i)=>'[1145] 김밥 '+i),[]);
  assert.deepEqual(r.log,['send 101']);
  assert.deepEqual(r.sizes,[51,50]);
  assert.equal(r.run.saved,101);
});
test('localized tags are matched by ID, never by position',()=>{
  const code=src.slice(src.indexOf('const productPcTranslation='),src.indexOf('async function pcProductRequest'));
  const parse=new Function(code.replace('return {batches:productBatches','return {parseMarked,batches:productBatches')+';return productPcTranslation.parseMarked')();
  const read=lines=>parse([[[lines.join('\n')]]],6);
  assert.deepEqual(read(['GM1002- B','GM1001 : A','GM1003៖ C','GM1004 D','GM１００５：E','GM1006: F']),['A','B','C','D','E','F']);
  assert.deepEqual(read(['GM1001: A','unmarked','GM1003: C','GM1003: duplicate','GM1004: a GM1005: b','GM1006: F']),['A','','','','','F']);
});
test('100 saves use 10 commits and a failed transaction does not add to progress',async()=>{
  for(const fail of [false,true]){
    let commits=0,rollbacks=0,connections=0,progress=0;
    const db={async connect(){connections++;return db},release(){},async query(sql,args){
      if(sql.includes('FOR SHARE'))return {rows:[{product_name:'현미'}]};
      if(sql.includes('FOR UPDATE'))return {rows:[{ko:'현미',source_lang:'ko'}]};
      if(sql==='COMMIT'){
        if(fail&&commits===2)throw Error('transaction failed');
        commits++;
      }
      if(sql==='ROLLBACK')rollbacks++;
      if(sql.includes('INSERT INTO gm_runtime_config'))progress=args[2];
      return {rows:[]};
    }};
    const pending=fill.savePc(db,{lang:'en',filter:'missing',items:Array.from({length:100},(_,i)=>({
      type:'PRODUCT',mall_code:'CPKR',code:String(i),source_text:'현미',text:'Rice'
    }))});
    if(fail)await assert.rejects(pending,/transaction failed/);
    else assert.equal((await pending).saved,100);
    assert.equal(progress,fail?20:100);
    assert.equal(rollbacks,fail?1:0);assert.equal(connections,fail?3:10);
  }
});
