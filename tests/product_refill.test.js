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
    if(sql.includes('clock_timestamp'))return {rows:[{last_full:stamp,cutoff:stamp}]};
    const [lang,cutoff,,,,last]=args;
    assert.equal(cutoff,stamp);
    assert.ok(sql.includes('t.product_id=q.translation_code')&&sql.includes('t.pi_vi=q.translation_code'));
    assert.equal(sql.split('t."'+lang+'"').length,3);
    after.push(+last);
    const en=sql.includes('^[ -~]');
    return {rows:data.slice(+last).filter(r=>!saved.has(r.code)&&
      (en?/^[ -~]+$/.test(r.source_text):/[가-힣]/.test(r.source_text))).slice(0,100)};
  }};
}
const start={priority:1,lang:'en',filters:['missing'],fillPhrases:true};
test('7 unique phrases + 93 from next page, 7 remaining, all 200 saves scoped to 100',async()=>{
  const db=fixture(Array.from({length:200},(_,i)=>'값'+(i<100?i%7:i)));
  const page=await fill.nextPc(db,start);
  assert.equal(page.items.length,193);
  assert.deepEqual(db.after,[0,100]);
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
  const db=fixture(['[2026] 상품','가'.repeat(1500),...Array.from({length:100},(_,i)=>'상품'+i)]);
  const page=await fill.nextPc(db,start);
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
