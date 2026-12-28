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
test('receipt associates an unambiguous arrival date only with the completed purchase',()=>{
 const dated=text.replace('총 결제금액','수요일 12/30 도착 예정\n총 결제금액');
 assert.equal(read(href,dated).receiptArrival,'12/30');
 assert.equal(read(href,'12/31 도착 예정\n'+dated).receiptArrival,undefined);
 assert.equal(read(href,text+' 12/31 도착 예정').receiptArrival,undefined);
});
test('Korean arrival date handles year boundary, expired and invalid dates',()=>{
 const parse=require('../auto-order/services/dispatch_arrival');
 const now=Date.parse('2026-12-27T15:01:00Z');
 assert.equal(parse('12/31',now),'2026-12-31');
 assert.equal(parse('1/2',now),'2027-01-02');
 for(const value of ['12/27','2/30','12/32',null,''])assert.equal(parse(value,now),null);
});

test('only an actual RocketPay challenge signals once, without input data',async()=>{
 const sent=[];let change;
 const body={innerText:'쿠페이 머니'};
 const context={window:{},top:{},location:new URL('https://rocketpay.coupang.com/rocketpay/pay/authentication'),
  innerWidth:320,innerHeight:400,document:{body},MutationObserver:class{constructor(cb){change=cb}observe(){}disconnect(){}},
  setInterval:()=>1,clearInterval(){},chrome:{runtime:{sendMessage:async msg=>{sent.push(Object.keys(msg));return {accepted:true}}}}};
 vm.runInNewContext(require('fs').readFileSync('auto-order-client/pc-runner/manual/extension/auth-watch.js','utf8'),context);
 assert.equal(sent.length,0);
 body.innerText='결제 비밀번호 6자리를 입력해주세요.';
 await change();await change();
 assert.deepEqual(sent,[['gmPaymentPrompt']]);
});
