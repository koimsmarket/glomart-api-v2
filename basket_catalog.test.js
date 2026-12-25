const {stamp,matches}=require('./services/basket_catalog');
const test=require('node:test'),assert=require('node:assert/strict');
test('cart expiry: boundary, quantity changes, missing time, live recheck and exact price',()=>{
 const now=Date.now(),ago=n=>new Date(now-n);
 for(const mall of ['CPKR','ALKR']){
 const r={mall_code:mall,pi_ii_vi:'123',amount:99,cart_item_key:'k',updated_at:ago(1)};
 const expected=[{key:'k',sku:'123',mall,amount:99}];
 stamp([r],now);assert(!matches([r],expected));
 r.added_at=ago(86399999);stamp([r],now);assert(matches([r],expected));
 r.quantity=5;stamp([r],now+1);assert(!matches([r],expected));
 r.detail_verified_at=ago(100);stamp([r],now);assert(matches([r],expected));
 expected[0].amount=98;assert(!matches([r],expected));
 assert.equal(r.amount,99);
 }
});

test('only a current explicit detail add can request a renewal',()=>{
 const {liveStart}=require('./services/basket_catalog');
 const now=Date.now();
 const body={source:'gm_detail',cart_detail_started:new Date(now-3000).toISOString()};
 assert.equal(+liveStart(body,now),now-3000);
 for(const value of [null,'bad',new Date(now+1).toISOString(),new Date(now-3600001).toISOString()]){
   assert.equal(liveStart({...body,cart_detail_started:value},now),null);
 }
 assert.equal(liveStart({...body,source:'guest'},now),null);
});
