'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const detail=require('../services/product/detail_i18n'),fill=require('../services/product/i18n_fill');
test('detail Korean text ignores images, blanks and duplicate paragraphs',()=>{
 assert.deepEqual(detail.sources({blocks:['상품  하나',{text:'상품 하나'},{type:'image',text:'사진'},'','상품 둘']}),['상품 하나','상품 둘']);
 assert.deepEqual(new Set(detail.targets),new Set(fill.scanLanguages));
 assert.equal(detail.targets.length,24);
});
test('detail save checks original, language and stale source',async()=>{
 const item={mall_code:'CPKR',code:'12345:abc',source_text:'상품'};
 const db={async query(sql,args){assert.deepEqual(args,['CPKR','12345:abc','상품','en','Product']);assert.match(sql,/source_text=\$3/);return {rowCount:0};}};
 for(const [lang,text] of [['ko','Product'],['en','상품'],['en','Product']])assert.equal((await detail.save(db,item,lang,text)).changed,0);
});
test('business fill returns detail pages and preserves catalog position',async()=>{
 const stamp='2026-12-20 08:00:00',pos=[stamp,'OPTION','CPKR','1'];
 const db={async query(sql){if(sql.includes('clock_timestamp'))return {rows:[{last_full:stamp,cutoff:stamp}]};
 assert.match(sql,/gm_detail_block_translation/);return {rows:[{type:'DETAIL',source_text:'신상품',pos:'12'}]};}};
 const page=await fill.nextPc(db,{...fill.shopCursor('en'),missingPosition:pos});
 assert.equal(page.cursor.detailAfter,'12');assert.deepEqual(page.cursor.missingPosition,pos);
 assert.deepEqual(page.items[0].missing,['en']);assert.equal(page.cursor.catalogTurn,true);
});
