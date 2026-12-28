'use strict';
function businessId(value){
 const id=String(value||'').replace(/[\s-]/g,'');
 if(!/^\d{10}$/.test(id)||/^0+$/.test(id))return '';
 const sum=[1,3,7,1,3,7,1,3,5,1].reduce((s,k,i)=>s+k*Number(id[i]),Math.floor(Number(id[8])*5/10));
 return sum%10?'':id;
}
// Runs only in this checkout document. No saving addresses, consenting or submitting payment.
function installPurchaseCheck(order,delivery,money,number,preview,cartUrl){
 if(location.origin!=='https://checkout.coupang.com'||(cartUrl?!preview||cartUrl!==location.href||!/^\/cart\/checkout\/\d+\/?$/.test(location.pathname):!/^\/direct\/checkout\/\d+\/?$/.test(location.pathname)))return {};
 const url=location.href;
 const tidy=x=>String(x||'').replace(/[\s,()-]/g,'');
 const digits=x=>String(x||'').replace(/\D/g,'');
 const state=globalThis.glomartOrderCheck;
 if(state)return {ok:state.order===order&&state.url===url&&state.number===number&&state.money===money&&state.preview===preview&&state.snapshot===JSON.stringify(delivery)};
 const note=document.getElementById?.('gm-trial-protection')||document.createElement('div');
 if(preview)note.id='gm-trial-protection';
 note.setAttribute('role','status');
 note.style.cssText='position:sticky;top:0;z-index:990;background:#fff3ce;color:#513700;padding:10px;text-align:center;font-weight:bold';
 document.body.prepend(note);
 const guard={url,order,number,money,preview,snapshot:JSON.stringify(delivery),filled:false,submitted:false};
 globalThis.glomartOrderCheck=guard;
 const reason=()=>{
  if(preview&&!guard.bound&&!guard.probing)return '시험 주문서 · 결제 금지';
  if(guard.bound||guard.probing){
   if(Date.now()>guard.until||location.href!==url)return '결제 대기 만료 · 다시 확인 필요';
   const body=document.body.innerText;
   const amounts=[...body.matchAll(/총\s*결제\s*금액\s*([\d,]+)\s*원/g)];
   if(amounts.length!==1||Number(amounts[0][1].replaceAll(',',''))!==(guard.bound||guard.probing)||
    !/쿠페이\s*머니/.test(body)||/원터치\s*결제/.test(body))return '결제 금액 또는 수단 확인 필요';
  }
  if(location.href!==url||!guard.filled)return '이번 주문의 새 배송지 입력 필요';
  const text=document.body.innerText;
  const address=tidy(text.split(/배송\s*요청사항/)[0].split(/배송지\s*변경/)[1]);
  const normalize=v=>tidy(v).replace(/^경기(?!도)/,'경기도');
  const expected=normalize(delivery.receiver_address1)+tidy(delivery.receiver_address2);
  const street=address.split(/휴대폰|연락처/)[0].replace(/^(최근배송지|기본배송지)/,'');
  const actual=normalize(guard.bound||guard.probing?tidy(String(text.split(/배송\s*요청사항/)[0].split(/배송지\s*변경/)[1]||'').split(/휴대폰|연락처/)[0].replace(/\s+\([^()]*,[^()]*\)\s*$/,'')).replace(/^(최근배송지|기본배송지)/,''):street);
  const recipient=tidy(text.split(/배송지\s*변경/)[0]).split('배송지').pop().replace(/^\|/,'');
  const phone=digits(delivery.phone);
  const name=tidy(delivery.receiver_name);
  if(!address||!name||phone.length<9||!address.endsWith(phone.slice(-4))||
     (recipient!==name&&recipient!==name[0]+'*'.repeat(Math.max(0,name.length-2))+name.at(-1))||
     !expected||actual!==expected)return '이번 주문 배송지 저장·선택 및 대조 필요';
  const memo=tidy(text.split(/배송\s*요청사항/)[1]?.split(/배송\s*1건/)[0]);
  if(!delivery.delivery_memo&&!guard.bound&&!guard.probing||memo.replace(/^변경/,'')!==tidy(/^(infrontofthedoor|atthedoor|leaveitatthedoor|leaveatthedoor)$/i.test(tidy(delivery.delivery_memo))?'문 앞':delivery.delivery_memo||'문 앞'))return '배송 메모 확인 필요';
  if(money||/잔액이 부족할 경우/.test(text)){
   if(!number)return '발주 도우미에 사업자등록번호 등록 필요';
   const section=tidy(text.split(/\n\s*현금영수증\s*\n/).at(1)?.slice(0,110));
   if(!/잔액이 부족할 경우/.test(text)||!guard.submitted||!section.includes('지출증빙')||!(section.includes(number.slice(-4))||section.includes(number.slice(0,2)+'******'+number.slice(-2)))||section.includes('입력해주세요'))return '사업자 지출증빙 신청 확인 필요';
  }
  return '';
 };
 const render=()=>{const msg=reason();const value=order+' · '+(msg||'배송지와 증빙 대조 완료 · 결제 전 최종 확인');if(note.textContent!==value)note.textContent=value;return msg;};
 const block=e=>{
  const btn=e.target.closest?.('button,a,[role=button],input[type=submit]');
  if(e.type!=='submit'&&(!btn||!tidy(btn.innerText||btn.value).endsWith('결제하기')))return;
  if(guard.bound&&e.type==='click'&&!e.isTrusted||render()){e.preventDefault();e.stopImmediatePropagation();note.scrollIntoView({block:'center'});}
 };
 window.addEventListener('click',block,true);
 window.addEventListener('submit',block,true);
 if(preview&&!cartUrl)guard.arm=(expected,amount,probe)=>{
  if(expected!==url||location.href!==url||!guard.filled||!guard.submitted||!money||guard.bound||!Number.isSafeInteger(amount)||amount<1)return false;
  guard.until=Date.now()+300000;
  if(probe){
   guard.probing=amount;
   try{guard.validation=reason();return !guard.validation;}finally{delete guard.probing;}
  }
  guard.bound=amount;
  if(!render())return true;
  guard.bound=null;return false;
 };
 render();
 const timer=setInterval(()=>{if(!note.isConnected||location.href!==url)clearInterval(timer);else render();},1000);
 return {ok:true};
}
function openExpenseForm(order){
 const guard=globalThis.glomartOrderCheck;
 if(!guard||guard.order!==order||guard.url!==location.href||!guard.money)return {};
 const frame=()=>[...document.querySelectorAll('iframe')].find(el=>el.contentDocument?.location.origin===location.origin&&el.contentDocument.location.pathname==='/api/v1/cashReceipt');
 if(frame())return {ok:true};
 const buttons=[...document.querySelectorAll('button')].filter(b=>b.getClientRects().length&&!b.disabled&&!b.form&&/^(입력|변경|수정)$/.test(b.innerText.trim())&&
  /^현금영수증(입력|변경|수정)$/.test(b.parentElement.innerText.replace(/\s/g,'')));
 if(buttons.length!==1)return {};
 buttons[0].focus();buttons[0].click();return {ok:true};
}
async function fillExpenseForm(order){
 for(let retry=0;retry<3;retry++){
  const result=await fill().catch(()=>({}));
  if(result.ok||result.note&&retry===2)return result;
  await new Promise(resolve=>setTimeout(resolve,500));
 }
 return {};
 async function fill(){
 const guard=globalThis.glomartOrderCheck;
 if(!guard||guard.order!==order||guard.url!==location.href||!guard.money||!guard.number)return {};
 const wait=()=>new Promise(r=>setTimeout(r,180));
 let doc;
 for(let n=0;n<20;n++){
  doc=[...document.querySelectorAll('iframe')].map(e=>e.contentDocument).find(d=>d?.location.origin===location.origin&&d.location.pathname==='/api/v1/cashReceipt');
  if(doc?.getElementById('cash-receipt__checkbox'))break;
  await wait();
 }
 const apply=doc?.getElementById('cash-receipt__checkbox');
 if(!apply||apply.disabled)return {note:'현금영수증 체크박스'};
 if(!apply.checked){apply.click();await wait();}
 const exp=doc.querySelector('input[type=radio][id^="cash-receipt__type-of-EXPENS"]');
 if(!exp||exp.disabled)return {note:'지출증빙 선택란'};
 if(!exp.checked){exp.click();await wait();}
 const sels=[...doc.querySelectorAll('select')].filter(x=>!x.disabled&&[...x.options].some(o=>o.text.trim()==='사업자등록번호'));
 if(sels.length!==1)return {note:'사업자등록번호 선택란'};
 const sel=sels[0],win=doc.defaultView;
 const option=[...sel.options].find(o=>o.text.trim()==='사업자등록번호');
 if(sel.value!==option.value){sel.value=option.value;sel.dispatchEvent(new win.Event('change',{bubbles:true}));await wait();}
 const field=()=>doc.getElementById('cash-receipt__number-input');
 let input=field();
 if(!input||input.disabled)return {note:'사업자번호 입력란 비활성'};
 if(input.value.includes('*')){
  input.focus();input.click();await wait();
  input=field();
 }
 if(!input||input.disabled||input.readOnly)return {note:'사업자번호 수정 불가'};
 input.focus();await wait();
 if(!input.isConnected)return {note:'번호 입력란 변경'};
 const set=Object.getOwnPropertyDescriptor(win.HTMLInputElement.prototype,'value').set;
 input.select();
 set.call(input,'');
 input.dispatchEvent(new win.InputEvent('input',{bubbles:true,inputType:'deleteContentBackward'}));
 await wait();
 for(const digit of guard.number){
  set.call(input,input.value+digit);
  input.dispatchEvent(new win.InputEvent('input',{bubbles:true,inputType:'insertText',data:digit}));
  input.dispatchEvent(new win.KeyboardEvent('keyup',{key:digit,code:'Digit'+digit,bubbles:true}));
 }
 input.dispatchEvent(new win.Event('change',{bubbles:true}));
 await wait();
 const valid=()=>apply.isConnected&&apply.checked&&exp.isConnected&&exp.checked&&sel.isConnected&&sel.value===option.value&&
  input.isConnected&&input.value.replace(/\D/g,'')===guard.number&&input.validity.valid;
 if(!valid())return {note:input.value.includes('*')?'지출증빙 번호 마스킹':'사업자등록번호 전체 일치 여부'};
 guard.verifiedReceiptInput=input;
 input.blur();
 await wait();
 doc.addEventListener('click',e=>{
  if(e.isTrusted&&e.target.closest('button')?.innerText.trim()==='선택완료')guard.submitted=valid();
 },true);
 return {ok:true};
}

}
async function applyExpense(order){
 const g=globalThis.glomartOrderCheck;
 if(!g||(!g.preview&&!g.filled)||!g.money||g.order!==order||g.url!==location.href||!g.number)return {};
 const find=()=>[...document.querySelectorAll('iframe')].map(x=>x.contentDocument).find(d=>d?.location.origin===location.origin&&d.location.pathname==='/api/v1/cashReceipt');
 const doc=find();
 if(!doc)return {};
 const wait=()=>new Promise(resolve=>setTimeout(resolve,250));
 const ready=()=>doc===find()&&location.href===g.url&&doc.getElementById('cash-receipt__checkbox')?.checked&&
  doc.querySelector('input[id^="cash-receipt__type-of-EXPENS"]:checked')&&
  doc.querySelector('select')?.selectedOptions[0]?.text.trim()==='사업자등록번호'&&
  ((el)=>el?.value.replace(/\D/g,'')===g.number||
   (g.verifiedReceiptInput===el&&el?.value===g.number.slice(0,2)+'******'+g.number.slice(-2)))(doc.getElementById('cash-receipt__number-input'));
 if(!ready())return {note:'지출증빙 번호 대조'};
 const checks=[...doc.querySelectorAll('input[type=checkbox]')].filter(e=>e.id!=='cash-receipt__checkbox'&&!e.checked);
 if(checks.length){
  const label=Array.from(checks[0].labels||[],x=>x.innerText).join('').replace(/\s/g,'');
  if(/선택|마케팅|광고/.test(label)||checks.length!==1||checks[0].disabled||!/^현금영수증발급을위하여.{0,80}5년간처리에동의합니다\.?$/.test(label))return {note:'현금영수증 발급 정보 처리 동의'};
  checks[0].click();await wait();
  if(!checks[0].checked||!ready())return {note:'동의 상태'};
 }
 const buttons=[...doc.querySelectorAll('button')].filter(b=>b.innerText.trim()==='선택완료'&&!b.disabled&&b.getClientRects().length);
 if(!ready()||buttons.length!==1)return {note:'지출증빙 선택완료 버튼'};
 // Wait for the receipt frame to finish re-rendering after consent.
 await wait();
 if(!ready()||checks.some(c=>!c.checked)||buttons[0].isConnected===false||buttons[0].disabled)return {note:'지출증빙 양식 변경'};
 buttons[0].focus?.();
 await wait();
 if(!ready()||buttons[0].disabled||buttons[0].isConnected===false)return {note:'사업자번호 선택 확인'};
 buttons[0].click();
 for(let n=0;n<16;n++){
  await wait();
  if(g.url!==location.href)return {};
  if(!find()||!doc.body?.getClientRects().length){
   const text=document.body.innerText.split(/\n\s*현금영수증\s*\n/)[1]?.slice(0,100).replace(/[\s-]/g,'')||'';
   if(text.includes('지출증빙')&&!text.includes('입력해주세요')&&(text.includes(g.number.slice(-4))||text.includes(g.number.slice(0,2)+'******'+g.number.slice(-2)))){
    g.submitted=true;return {ok:true,note:'지출증빙 신청 선택 확인'};
   }
  }
 }
 return {note:find()?'지출증빙 양식 미완료':'지출증빙 신청 결과 대조'};
}

function armBoundCheckout(order,url,amount,probe=false){
 const guard=globalThis.glomartOrderCheck;
 return {ok:guard?.order===order&&guard.arm?.(url,amount,probe)===true,reason:guard?.validation||'주문서 인증 상태'};
}
