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

test('picker binds matching recipients to one checkout and rejects changed details and cross-origin forms',()=>{
 const d={checkout:'123',receiver_name:'테스트',receiver_address1:'서울시 테스트로 1',receiver_address2:'101호',phone:'01000000000'};
 let clicks=0;
 const location=new URL('https://id.coupang.com/addressbook/picker?checkoutId=123');
 const buttons=[1,2].map(()=>{
  const b={innerText:'선택',type:'submit',tagName:'BUTTON',form:{action:location.href},getClientRects:()=>[{}],getAttribute:()=>null,hasAttribute:()=>false,click(){clicks++}};
  b.parentElement={attributes:[],matches:()=>false,contains:v=>v===b,innerText:'테스트\n서울시 테스트로 1, 101호\n010-0000-0000\n문 앞\n수정\n선택'};
  return b;
 });
 const select=vm.runInNewContext(source+'\nselectSavedRecipient',{URL,location,document:{querySelectorAll:()=>buttons},getComputedStyle:()=>({boxShadow:'none',outlineColor:'transparent',borderColor:'none',borderTopColor:'black'})});
 select({...d,checkout:'321'},true);
 select({...d,phone:'01012345678'},true);
 select({...d,receiver_address2:'102호'},true);
 select(d,false);
 let edits=0;
 buttons[0].parentElement.querySelectorAll=()=>[{...buttons[0],innerText:'수정',click:()=>edits++}];
 assert.equal(select(d,'edit').opened,true);
 select({...d,phone:'01012345678'},'edit');
 buttons[0].parentElement.innerText+='기본 배송지';
 buttons[1].parentElement.innerText+='기본 배송지';
 select(d,'edit');
 assert.equal(edits,1);
 for(const b of buttons)b.parentElement.innerText=b.parentElement.innerText.replace('기본 배송지','');
 buttons[0].form.action='https://checkout.coupang.com/payment';
 select(d,true);assert.equal(clicks,0);
 buttons[0].form.action=location.href;
 assert.equal(select(d,true).selected,true);assert.equal(clicks,1);
});
test('shipping verification accepts masked name after separator, requires exact detail, phone suffix and memo',()=>{
 const document={body:{innerText:'배송지 | 테*트\n배송지 변경\n서울시 테스트로 1, 101호 (동, 건물)\n휴대폰 : 010-****-0000\n배송 요청사항\n변경\n문 앞\n배송 1건 중 1'}};
 const verify=vm.runInNewContext(source+'\nverifyDelivery',{document,location:new URL('https://checkout.coupang.com/direct/checkout/123')});
 const d={receiver_name:'테스트',receiver_address1:'서울시 테스트로 1',receiver_address2:'101호',phone:'01000000000'};
 assert.ok(verify(d).ok);
 for(const change of [{receiver_address2:'102호'},{phone:'01000000001'},{receiver_name:'홍길동'}])assert.equal(verify({...d,...change}).ok,false);
 document.body.innerText=document.body.innerText.replace('문 앞','경비실');
 assert.equal(verify(d).ok,false);
});
