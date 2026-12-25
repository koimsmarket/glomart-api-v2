const {quote,matches}=require('./services/basket_catalog');
const test=require('node:test'),assert=require('node:assert/strict');
test('one query, exact variants, both price directions and no fallback',async()=>{
 const rows=[1,2,3,4,5,6].map(i=>({mall_code:'CPKR',pi_ii_vi:'1_2_'+i,amount:100,cart_item_key:String(i),product_name:'상품, 5개',option_name:'30개',quantity:3,product_url:'original'}));
 let calls=0;
 await quote({query:async(sql,args)=>{
   calls++;assert.equal(args[2].length,6);
   return {rows:rows.slice(0,5).map((r,i)=>({sku:r.pi_ii_vi,mall:r.mall_code,normal_price:[90,110,10,11,0][i],enabled:i!==3,sale_status:'active',soldout_yn:i===2?'Y':'N',label:'30개'}))};
 }},rows);
 assert.equal(calls,1);
 assert.deepEqual(rows.map(r=>r.catalog_status),['available','available','soldout','inactive','unknown','unknown']);
 assert.deepEqual(rows.slice(0,2).map(r=>r.amount),[90,110]);
 assert.equal(rows[0].product_name,'상품, 30개');
 assert.equal(rows[0].quantity,3);assert.equal(rows[0].product_url,'original');
 const expected=rows.map(r=>({sku:r.pi_ii_vi,mall:r.mall_code,key:r.cart_item_key,amount:r.amount}));
 assert(matches(rows.slice(0,2),expected.slice(0,2)));
 assert(!matches(rows,expected));expected[0].amount=100;assert(!matches(rows.slice(0,1),expected.slice(0,1)));
});
