'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {normalize,snapshot,learn}=require('../services/product/stored_search_url');
const {landing,orderLanding}=require('../services/product/landing');
const good='https://www.coupang.com/vp/products/8636312976?itemId=25058766924&vendorItemId=92063029455&q=%EC%83%9D%EC%84%A0+%EC%86%8C%EC%8A%A4&searchId=db293f406187072&sourceType=search&rank=27&itemsCount=60&searchRank=27';
const bad=good.replace('+','%2B');
test('stored fish, option, order, nested URL and detail snapshots',async()=>{
 assert.equal(normalize(bad),good);
 assert.equal(landing(bad).value,good);
 assert.equal(await orderLanding(null,'8636312976_25058766924_92063029455',{product_url:bad}),good);
 const wrap=u=>'https://m.glomart.kr/product/gm_detail.html?product_url='+encodeURIComponent(u)+'&other=a%20b';
 assert.equal(normalize(wrap(bad)),wrap(good));
 assert.deepEqual(snapshot({pageUrl:bad,blocks:[bad]}),{pageUrl:good,blocks:[bad]});
});
test('only query spaces, never literal plus, foreign host or fragment',()=>{
 for(const q of ['A%2BB','1%2B1','C%2B%2B','A%252BB','%EC%82%AC%EA%B3%BC%2B%EB%B0%B0']){
  const u=good.replace(/q=[^&]*/,'q='+q);
  assert.equal(normalize(u),u);
 }
 for(const u of [good,bad.replace('www.coupang.com','example.com'),bad+'&q=x',good+'#q=a%20b'])assert.equal(normalize(u),u);
 for(const separator of [' ','%20','+'])assert.equal(normalize(good.replace('+',separator)+'&ref=a%20b'),good+'&ref=a%20b');
});
test('use confirmed Korean spacing and avoid ambiguous alternatives',async()=>{
 const phrase=String.fromCodePoint(0xAD70,0xB9CC,0xB450)+' 2';
 const url=good.replace(/q=[^&]*/,'q='+encodeURIComponent(phrase).replace('%20','%2B'));
 await learn({query:async()=>({rows:[{word:phrase}]})});
 assert.equal(normalize(url),url.replace('%2B','+'));
 await learn({query:async()=>({rows:[{word:phrase.replace(' ','+')}]})});
 assert.equal(normalize(url),url);
});
