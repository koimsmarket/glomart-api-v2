'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),vm=require('node:vm'),fs=require('node:fs');
const source=fs.readFileSync('auto-order-client/pc-runner/manual/extension/direct.js','utf8');
function checkout({blocked=false,oneTouch=false,unchanged=false}={}){
 let clicks=0;
 const icon={getBoundingClientRect:()=>({width:20,height:20,right:94}),closest:()=>blocked,click(){clicks++;}};
 const row={innerText:'쿠페이 머니: 0원 최대 캐시적립',isConnected:true,contains:x=>x===icon,querySelector:()=>null,querySelectorAll:()=>[],closest:()=>false,matches:()=>false};
 const target={innerText:'쿠페이 머니',parentElement:row,children:[],getClientRects:()=>[{}],getBoundingClientRect:()=>({left:100,top:10,height:20}),scrollIntoView(){},closest:()=>false};
 const document={elementFromPoint:()=>icon,querySelectorAll:s=>s.startsWith('input')?[]:[target],querySelector:()=>null,body:{get innerText(){return '결제수단 쿠페이머니: 0원 '+(oneTouch?'원터치 결제':'')+(clicks&&!unchanged?'충전계좌':'일시불 결제만 가능')+' 법인카드 최종 결제 금액';}}};
 const select=vm.runInNewContext(source+'\nmoneyOnly',{document,location:new URL('https://checkout.coupang.com/direct/checkout/123456789'),setTimeout:f=>f()});
 return {select,count:()=>clicks};
}
test('expanded money with balance below cashback is detected without clicks',async()=>{
 const document={querySelectorAll(){throw Error('should not click');},body:{innerText:'결제수단\n구매안전 서비스\n쿠페이 머니\n최대 캐시적립\n18,000원\n잔액이 부족할 경우\n쿠페이 머니 충전 계좌는 마이쿠팡\n법인카드'}};
 const select=vm.runInNewContext(source+'\nmoneyOnly',{document,location:new URL('https://checkout.coupang.com/direct/checkout/123456789')});
 assert.equal((await select()).note,'쿠페이머니 선택됨');
});
test('zero balance: select money once, never click charge or pay',async()=>{
 const t=checkout();assert.equal((await t.select()).note,'쿠페이머니 선택됨');assert.equal(t.count(),1);
});
test('zero balance without a change is not selection',async()=>{
 const t=checkout({unchanged:true});assert.doesNotMatch((await t.select()).note,/선택됨/);assert.equal(t.count(),1);
});
test('no clicks on one-touch or blocked targets',async()=>{
 for(const opt of [{blocked:true},{oneTouch:true}]){const t=checkout(opt);await t.select();assert.equal(t.count(),0);}
});
