'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),vm=require('node:vm'),fs=require('node:fs');
const source=fs.readFileSync('auto-order-client/pc-runner/manual/extension/expense.js','utf8');
const page='배송지 김*수\n배송지 변경\n최근배송지\n경기도 테스트로 10, 203호\n휴대폰 : 010-****-5678\n배송 요청사항\n변경\n문 앞\n배송 1건 중 1\n잔액이 부족할 경우\n현금영수증\n변경\n지출증빙 123-**-**9015\n';
function fixture(){
 const handlers={},note={style:{},setAttribute(){},scrollIntoView(){}},body={innerText:page,prepend(){}};
 const c=vm.createContext({document:{body,createElement:()=>note},location:new URL('https://checkout.coupang.com/direct/checkout/12345'),setInterval(){},window:{addEventListener:(e,f)=>handlers[e]=f},profileKey:p=>p.id});
 vm.runInContext(source,c);
 const start=(num='1234569015',preview=false)=>c.installPurchaseCheck('a',{receiver_name:'김영수',phone:'01012345678',receiver_address1:'경기 테스트로 10',receiver_address2:'203호',delivery_memo:'문 앞'},true,num,preview);
 const denied=()=>{let blocked=false;handlers.click({type:'click',target:{closest:()=>({innerText:'결제하기'})},preventDefault(){blocked=true},stopImmediatePropagation(){}});return blocked};
 return {start,denied,body,c,note};
}
test('malformed business registration numbers rejected',()=>{
 const {c}=fixture(),p={id:1,mall:'CPKR'};
 assert.equal(c.businessId('0000000000'),'');assert.equal(c.businessId('123'),'');
 assert.equal(c.businessId('123-45-67891'),'1234567891');
});
test('no reuse of recent delivery or old receipt and recheck on every click',()=>{
 const {start,denied,c,body,note}=fixture();assert.ok(start().ok);assert.ok(denied());
 const g=c.glomartOrderCheck;g.filled=true;assert.ok(denied());g.submitted=true;
 assert.equal(denied(),false,note.textContent);
 for(const [a,b] of [['203호','203호1'],['5678','1234'],['김*수','김*진'],['문 앞','경비실'],['지출증빙','소득공제'],['9015','1111'],['잔액이 부족할 경우','카드']]){
  body.innerText=page.replace(a,b);assert.ok(denied(),a);
 }
});
test('unregistered recipient business or test page never passes',()=>{
 for(const args of [['',false],['1234569015',true]]){
  const {start,c,denied}=fixture();start(...args);Object.assign(c.glomartOrderCheck,{filled:true,submitted:true});assert.ok(denied());
 }
});

