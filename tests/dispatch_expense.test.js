'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),vm=require('node:vm'),fs=require('node:fs');
const source=fs.readFileSync('auto-order-client/pc-runner/manual/extension/expense.js','utf8');
const page='배송지 김*수\n배송지 변경\n최근배송지\n경기도 테스트로 10, 203호\n휴대폰 : 010-****-5678\n배송 요청사항\n변경\n문 앞\n배송 1건 중 1\n잔액이 부족할 경우\n현금영수증\n변경\n지출증빙 123-**-**9015\n';
function fixture(){
 const handlers={},note={style:{},setAttribute(){},scrollIntoView(){}},body={innerText:page,prepend(){}};
 const c=vm.createContext({document:{body,createElement:()=>note},location:new URL('https://checkout.coupang.com/direct/checkout/12345'),setInterval(){},window:{addEventListener:(e,f)=>handlers[e]=f},profileKey:p=>p.id});
 vm.runInContext(source,c);
 const start=(num='1234569015',preview=false)=>c.installPurchaseCheck('a',{receiver_name:'김영수',phone:'01012345678',receiver_address1:'경기 테스트로 10',receiver_address2:'203호',delivery_memo:'문 앞'},true,num,preview);
 const denied=()=>{let blocked=false;handlers.click({type:'click',isTrusted:true,target:{closest:()=>({innerText:'결제하기'})},preventDefault(){blocked=true},stopImmediatePropagation(){}});return blocked};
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

test('receipt masked by Coupang must match both visible ends after full input comparison',async()=>{
 for(const [display,ok] of [['12******15',true],['42******15',false],['12******99',false],['12*****15',false]]){
  for(const preview of [true,false]){
   const {start,c,denied,body}=fixture();start('1234569015',preview);
   const g=c.glomartOrderCheck;
   body.innerText=page.replace('지출증빙 123-**-**9015',display+' (지출증빙)');
   g.filled=true;
   if(preview){
    let open=true;
    const doc={location:new URL('/api/v1/cashReceipt',c.location),getElementById:()=>({checked:true,value:g.number}),
     querySelector:()=>({selectedOptions:[{text:'사업자등록번호'}]}),
     querySelectorAll:q=>q==='button'?[{innerText:'선택완료',getClientRects:()=>[1],click(){open=false}}]:[]};
    c.document.querySelectorAll=()=>open?[{contentDocument:doc}]:[];
    c.setTimeout=f=>f();
    assert.equal(!!(await c.applyExpense('a')).ok,ok);
    assert.equal(g.submitted,ok);
    assert.ok(denied());
   }else{
    g.submitted=true;assert.equal(denied(),!ok);
   }
  }
 }
});
test('only receipt processing consent is applied in preview and live checkout',async()=>{
 for(const preview of [true,false])for(const optional of [true,false]){
  const {start,c,body}=fixture();start('1234569015',preview);
  c.glomartOrderCheck.filled=true;
  let open=true;
  const box={checked:false,labels:[{innerText:'현금영수증 발급을 위하여 '+(optional?'선택 광고':'발급 정보를 ')+'5년간 처리에 동의합니다.'}],click(){this.checked=true}};
  const doc={location:new URL('/api/v1/cashReceipt',c.location),getElementById:()=>({checked:true,value:'1234569015'}),
   querySelector:()=>({selectedOptions:[{text:'사업자등록번호'}]}),
   querySelectorAll:q=>q==='button'?[{innerText:'선택완료',getClientRects:()=>[1],click(){open=false}}]:[box]};
  c.document.querySelectorAll=()=>open?[{contentDocument:doc}]:[];c.setTimeout=f=>f();
  assert.equal(!!(await c.applyExpense('a')).ok,!optional);
  assert.equal(box.checked,!optional);assert.equal(open,optional);
 }
});

test('bound order remains locked until checkout verification and relocks on change',()=>{
 const {c,body,start,denied}=fixture();
 start('1234569015',true);
 body.innerText=body.innerText.replace('배송지 김','배송지 | 김')+'\n쿠페이머니\n총 결제 금액\n14,900\n원';
 const guard=c.glomartOrderCheck;
 guard.filled=guard.submitted=true;
 assert.ok(denied());
 assert.ok(c.armBoundCheckout('a',c.location.href,14900,true).ok);
 assert.ok(denied());
 assert.equal(c.armBoundCheckout('wrong',c.location.href,14900).ok,false);
 assert.ok(c.armBoundCheckout('a',c.location.href,14900).ok);
 assert.equal(denied(),false);
 body.innerText=body.innerText.replace('14,900','15,000');
 assert.ok(denied());
});
