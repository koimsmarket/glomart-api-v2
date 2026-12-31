const test=require('node:test'),assert=require('node:assert/strict');
const snapshot=require('../services/main_snapshot'),main=require('../services/main_display');
test('03 KST cycle and 25 translations with Korean fallback',()=>{
 assert.equal(snapshot.cycle(Date.parse('2026-12-31T02:59:59+09:00')),'2026-12-30');
 assert.equal(snapshot.cycle(Date.parse('2026-12-31T03:00:00+09:00')),'2026-12-31');
 assert.equal(main.languages.length,25);
 const item={product_name:'상품',translations:{ko:'상품',en:'product'}};
 for(const lang of main.languages) assert.equal(main.localize(item,lang).title,lang==='en'?'product':'상품');
 item.translations.ko='다른 상품';
 assert.equal(main.localize(item,'en').title,'상품');
});
