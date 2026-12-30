'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {korean,detailLink}=require('../services/product/coupang_keyword');
const pool={query:async()=>({rows:[]})};
test('English requests are resolved or held without losing model codes',async()=>{
 assert.equal(await korean(pool,'fish sauce'),'피쉬소스');
 assert.equal(await korean(pool,'untranslated phrase'),'');
 for(const value of ['군만두','부사사과 10kg','USB','A123'])assert.equal(await korean(pool,value),value);
});
test('outbound query preserves exact supplier identity and ranking',async()=>{
 const link='https://www.coupang.com/vp/products/8636312976?itemId=25058766924&vendorItemId=92063029455&q=fish%20sauce&searchId=db293f406187072&sourceType=search&rank=27&itemsCount=60&searchRank=27';
 const ko=link.replace('fish%20sauce',encodeURIComponent('피쉬소스'));
 assert.equal(await detailLink(pool,link),ko);
 assert.equal(await detailLink(pool,ko),ko);
 assert.equal(await detailLink(pool,link+'&q=other'),'');
});

test('generated search and fallback links use form encoding once',()=>{
 const {formQuery}=require('../services/product/coupang_keyword');
 const {fallbackSearchUrl}=require('../services/GM_SEARCH_RANKER');
 const q='만두 군만두 1.4kg 2봉 A+B & 10%';
 const expected=encodeURIComponent(q).replace(/%20/g,'+');
 assert.equal(formQuery({q,channel:'user'}),'q='+expected+'&channel=user');
 const url=fallbackSearchUrl('42622560',{productId:'42622560',itemId:'24152455926',vendorItemId:'3360645263'},q);
 assert.ok(url.includes('&q='+expected+'&searchId='));
 assert.equal(new URL(url).searchParams.get('q'),q);
});
test('only translated q is rewritten, other bytes and original Korean links are preserved',async()=>{
 const raw='https://www.coupang.com/vp/products/42622560?itemId=24152455926&vendorItemId=3360645263&q=fish%20sauce&ref=a%20b%2Bc&rank=16#frag';
 const translation={query:async()=>({rows:[{main_keyword_ko:'생선 소스'}]})};
 const expected=raw.replace('fish%20sauce',encodeURIComponent('생선')+'+'+encodeURIComponent('소스'));
 assert.equal(await detailLink(translation,raw),expected);
 for(const link of [expected,expected.replace('+','%20')])assert.equal(await detailLink(pool,link),link);
});
