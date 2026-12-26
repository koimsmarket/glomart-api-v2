'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),vm=require('node:vm');
const src=require('node:fs').readFileSync('auto-order-client/pc-runner/manual/extension/worker.js','utf8');
const functions=src.slice(src.indexOf('function checkoutNumber'),src.indexOf('chrome.tabs?.onUpdated'));
const checkout='1234567890123',vendor='12345678901234';
const href='https://mc.coupang.com/ssr/desktop/thank-you?orderId='+vendor+'&price=27200&checkoutId='+checkout;
const text='주문이 완료되었습니다.\n총 결제금액\n외환카드 / 일시불\n21,100원\n주문 상세보기';
function read(url,innerText=text){
 return vm.runInNewContext(functions+';readPaidReceipt(checkout)',{URL,location:{href:url},document:{body:{innerText}},checkout});
}
test('receipt reads billed amount, never the query price or card name',()=>{
 assert.deepEqual({...read(href)},{vendor,cost:21100});
 assert.deepEqual({...read(href,text.replace('외환카드 / 일시불','쿠페이 머니'))},{vendor,cost:21100});
 for(const u of [href+'1',href+'&orderId='+vendor,href.replace('mc.','other.'),href.replace('thank-you','order')])assert.equal(read(u),undefined);
 for(const word of ['결제 실패','입금 대기','결제 대기'])assert.equal(read(href,word+text),undefined);
 assert.equal(read(href,text.replace('21,100원','')),undefined);
});
test('a mismatched total or an unrelated tab cannot submit a receipt',async()=>{
 for(const [id,cost,expected] of [[2,21100,0],[1,21101,0],[1,21100,1]]){
  const calls=[],data={'receipt:1':{center:9,expires:Date.now()+10000,body:{cost,checkout,order:'test'}}};
  const c={URL,site:'https://biz.glomart.kr',chrome:{storage:{session:{get:async()=>data,remove:async k=>delete data[k]}},tabs:{get:async()=>({url:'https://biz.glomart.kr/dispatch/'})}},
   request(){},displayWatch(){},inject:async(t,f,a,b)=>{
    if(t===1)return read(href);
    if(a==='receipt'){calls.push(b);return {vendor,order:'test'};}
   }};
  vm.runInNewContext(functions,c);
  await c.capturePaidTab(id);await c.capturePaidTab(id);
  assert.equal(calls.length,expected);
 }
});
