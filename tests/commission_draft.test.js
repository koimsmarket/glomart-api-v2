'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const policy=require('../services/gpay_reward_policy');
const {defaults,validate,preview}=require('../public/builder/GM_COMMISSION_DRAFT');
test('five levels plus one SmartFit credit and exactly one margin',()=>{
 assert.deepEqual(preview(defaults,'1.00',100000),[{percent:'7.70',amount:7700},{percent:'6.10',amount:6100}]);
 assert.equal(preview(defaults,'2.50',100000)[0].amount,9200);
});
test('validate the full set in hundredths of a percent',()=>{
 for(const step1 of ['1.234','-1','NaN','','100.01','1e-2',null,[]])assert.throws(()=>validate({...defaults,step1}));
 assert.throws(()=>validate({...defaults,other:'0'}));
 assert.doesNotThrow(()=>validate({...defaults,step1:'0.01'}));
});
test('buyer fallback is 1.00 and an existing setting wins',async()=>{
 assert.equal(await policy.getPercent({query:async()=>({rows:[]})}),1);
 assert.equal(await policy.getPercent({query:async()=>({rows:[{config_value:'2.50',enabled:true}]})}),2.5);
 assert.equal(policy.rewardForPaidProduct(100000,0.01),1000);
});
const {dailySales}=require('../services/shop_sales_summary');
const line={seller_id:'seller',buyer_id:'seller',fit_recipient:'seller',seller_kind:'business',order_no:'A',line_id:1,
 ordered_at:'2026-12-22T15:00:00Z',rates:defaults,net_paid:100000,payment_status:'paid'};
const daily=(rows)=>dailySales(rows,'seller','2026-12-23');
test('same seller as buyer earns the normal margin and SmartFit once',()=>{
 const r=daily([line,{...line,line_id:2,seller_id:'another'},{...line,line_id:3,ordered_at:'2026-12-22T14:59:59Z'}]);
 assert.deepEqual(r.ordered,{items:1,sales:100000,margin:3300,smartfit:1000});
 assert.throws(()=>daily([line,line]));
});
test('shipping, confirmed sale, cancellation and refund are mutually exclusive',()=>{
 const r=daily([{...line,item_shipping_status:'in_transit',fit_recipient:'other'},
  {...line,line_id:2,purchase_confirmed_yn:'Y',seller_kind:'individual'},
  {...line,line_id:3,purchase_confirmed_yn:'Y',payment_status:'refunded'},
  {...line,line_id:4,cancel_status:'requested'}]);
 assert.equal(r.shipping.smartfit,0);
 assert.equal(r.shipping.margin,3300);
 assert.equal(r.confirmed.margin,1700);
 assert.equal(r.confirmed.smartfit,1000);
 assert.equal(r.excluded.sales,0);
 assert.equal(r.held.margin,0);
});
