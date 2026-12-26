'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const parse=require('../auto-order-client/pc-runner/manual/extension/card-tax');
test('capture only matched card amounts and never infer VAT from total',()=>{
 const url='https://payment.coupang.com/v2/card-receipt/view?orderId=12345678901234&vendorIds=A1&cancel=false';
 const lines=['주문번호 12345678901234','카드종류 외환카드','승인번호 123456','과세금액 3,636원','비과세금액 17,100원','부가세 364원','합계금액 21,100원'];
 assert.deepEqual(parse(lines,url),{vendor:'12345678901234',taxable:3636,nonTaxable:17100,vat:364,total:21100});
 for(const u of [url.replace('false','true'),url.replace('1234','2222'),url+'&orderId=12345678901234'])assert.equal(parse(lines,u),undefined);
 for(const l of [lines.slice(1),lines.slice(0,-1),[...lines,'취소'],[...lines,'부가세 364원'],[...lines.slice(0,-1),'합계금액 21,101원']])assert.equal(parse(l,url),undefined);
});
