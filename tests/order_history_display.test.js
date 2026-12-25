'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {normalizeOrder}=require('../services/order_history_service');
function line(raw){return normalizeOrder({},[raw]).items[0];}
test('recover missing unit price from line total alone',()=>{
  for(const [quantity,product_amount,expected] of [[1,5400,5400],[2,21840,10920],[1,0,0],[0,200,0]]){
    const row={quantity,product_amount,delivery_fee:3000,customer_order_price:'0',mall_sale_price:22180};
    assert.equal(line(row).customer_order_price,expected);
    assert.equal(row.customer_order_price,'0');
  }
});
test('preserve explicit historical unit price',()=>{
  assert.equal(line({customer_order_price:5000,product_amount:4000,quantity:1}).customer_order_price,5000);
});
test('legacy translation is bound to exact text, never a reused product ID',()=>{
  const raw={option_name:'5kg 75-100미 × 1세트',product_name:'기본상품'};
  assert.match(line(raw).history_translations.vi.option_name,/75–100/);
  assert.equal(line(raw).product_name,raw.product_name);
  assert.deepEqual(line({option_name:'6kg 75-100미 × 1세트'}).history_translations,{});
});
