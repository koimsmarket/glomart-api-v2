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
