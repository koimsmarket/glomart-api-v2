const test=require('node:test'),assert=require('node:assert/strict');
const read=require('../auto-order-client/pc-runner/manual/extension/shipment');
const url='https://mc.coupang.com/ssr/desktop/shiptrack?orderId=12345678901&invoiceNumber=123456789012&vendorItemIds=2345678901';
const text='내일(화) 도착\n고객님이 주문하신 상품이 배송시작되었습니다.\n결제완료 상품준비중 배송시작 배송중 배송완료\n로켓배송 송장번호 123456789012';
test('read actual shipment message, not static progress labels',()=>{
 const parsed=read(url,text,new Date('2026-12-27T20:00:00Z'));
 assert.equal(parsed.stage,'shipped');
 assert.equal(parsed.arrival,'2026-12-29');
 assert.equal(read(url,text.replace('배송시작되었습니다','배송중입니다')).stage,'in_transit');
 assert.equal(read(url,text.replace('배송시작되었습니다','배송완료되었습니다')).stage,'delivered');
 assert.equal(read(url,text.replace('배송시작되었습니다','상품준비중입니다')),undefined);
 assert.equal(read(url,text.repeat(2)),undefined);
 assert.equal(read(url+'&vendorItemIds=123456789',text),undefined);
 assert.equal(read(url,text.replace('123456789012','123456789013')),undefined);
});
