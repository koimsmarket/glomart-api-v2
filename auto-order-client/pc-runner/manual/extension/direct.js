// Runs only on an verified direct or cart checkout. No submission or payment action.
function directPage(order,action){
 const count=Number(order.quantity??1);if(!Number.isSafeInteger(count)||count<1)return {error:'주문 수량'};
 const url=new URL(location.href),tidy=s=>String(s||'').replace(/\s+/g,'').toLowerCase();
 const multi=order.cart;
 if(multi){
  const ids=url.searchParams.getAll('item[]').flatMap(x=>x.split(',')).sort();
  if(url.href!==multi.url||url.origin!=='https://checkout.coupang.com'||!/^\/cart\/checkout\/\d+\/?$/.test(url.pathname)||
    multi.lines.length<2||new Set(multi.lines.map(x=>x.vendor)).size!==multi.lines.length||
    JSON.stringify(ids)!==JSON.stringify(multi.lines.map(x=>x.vendor+':'+x.quantity).sort()))return {error:'일괄 주문서 판매 옵션'};
 }else if(url.origin!=='https://checkout.coupang.com'||!/^\/direct\/checkout\/\d+\/?$/.test(url.pathname)||
    url.searchParams.getAll('item[]').join(',')!==order.vendor+':'+count)return {error:'주문서 판매 옵션'};
 const lines=document.body.innerText.split('\n').map(tidy).filter(Boolean);
 const amounts=lines.filter((v,i)=>lines[i-1]==='총결제금액'&&/^\d[\d,]*원$/.test(v));
 const cost=Number(amounts[0]?.replace(/[^\d]/g,''));
 const name=tidy(order.name).replace(/,1개,\d+(?:\.\d+)?(?:kg|g)$/,'');
 const opt=tidy(order.option).match(/^(\d+(?:\.\d+)?(?:kg|g))[×x*]([1-9]\d*개)$/);
 const titles=lines.filter(l=>opt?[name+','+opt[2]+','+opt[1],name+','+opt[1]+','+opt[2]].includes(l):
  !!order.option&&l===name+','+tidy(order.option).replace('×',','));
 if(multi){
  const counts=lines.map(s=>s.match(/^수량(\d+)개\//)?.[1]).filter(Boolean).sort();
  if(!lines.includes('주문/결제')||JSON.stringify(counts)!==JSON.stringify(multi.lines.map(x=>String(x.quantity)).sort())||
   amounts.length!==1||!Number.isSafeInteger(cost)||cost<=0||cost!==order.cost||!Number.isSafeInteger(order.amount)||cost>order.amount)
   return {error:'일괄 주문서 수량·총액'};
 }else if(!Number.isSafeInteger(order.amount)||!name||titles.length!==1||lines.filter(v=>/^수량\d+개/.test(v)).length!==1||
  !['배송비','무료배송'].some(label=>lines[lines.indexOf(titles[0])+1]?.startsWith('수량'+count+'개/'+label))||!lines.includes('주문/결제')||
  amounts.length!==1||!Number.isSafeInteger(cost)||cost<1||cost>order.amount||
  (order.cost&&cost!==order.cost))return {error:'주문서 상품·수량·총액'};
 if(action==='verify')return {cost};
 if(!['change','add'].includes(action))return {error:'허용되지 않은 작업'};
 const buttons=Array.from(document.querySelectorAll('button,a,[role="button"]')).filter(el=>el.getClientRects().length&&
  !el.disabled&&el.getAttribute('aria-disabled')!=='true'&&getComputedStyle(el).visibility!=='hidden');
 const labels=action==='change'?['배송지변경']:['배송지추가','새배송지추가','+배송지추가','+새배송지추가'];
 const targets=buttons.filter(el=>labels.includes(tidy(el.innerText)));
 if(targets.length!==1)return {error:labels[0]+' 버튼'};
 const el=targets[0];
 if(el.form||el.closest('form')||el.hasAttribute('form')||el.getAttribute('type')==='submit'||el.tagName==='A')return {error:'배송지 이동 방식'};
 el.click();return {cost};
}
function addressPicker(){
 const url=new URL(location.href);
 if(!['https://id.coupang.com','https://mc.coupang.com','https://checkout.coupang.com'].includes(url.origin)||
    !/\/(addressbook|address|addresses)(\/|$)/i.test(url.pathname))return {error:'배송지 목록 경로'};
 if(url.pathname==='/addressbook/new')return {form:true};
 const candidates=Array.from(document.querySelectorAll('button,a,[role="button"]')).filter(el=>el.getClientRects().length&&
  !el.disabled&&el.getAttribute('aria-disabled')!=='true'&&getComputedStyle(el).visibility!=='hidden'&&
  /^\+?(새)?배송지추가$/.test(el.innerText.replace(/\s+/g,'')));
 if(candidates.length!==1)return {error:'새 배송지 추가 버튼'};
 const b=candidates[0];
 if(url.pathname!=='/addressbook/picker'||url.origin!=='https://id.coupang.com')return {error:'배송지 선택 경로'};
 const form=b.form||b.closest('form');
 if(b.tagName==='BUTTON'&&form&&b.type!=='button'){
  const dest=new URL(b.getAttribute('formaction')||form.action,location.href);
  if(dest.origin!==url.origin||dest.pathname!=='/addressbook/new'||(b.getAttribute('formmethod')||form.method)!=='get')return {error:'배송지 선택 양식 '+b.type+' '+form.method+' '+dest.pathname.slice(0,40)};
 }
 if(b.tagName==='A'&&(new URL(b.href).origin!==url.origin||new URL(b.href).pathname!=='/addressbook/new'))return {error:'배송지 추가 주소'};
 b.click();return {opened:true};
}
function editSlot(index){
 if(location.origin!=='https://id.coupang.com'||location.pathname!=='/addressbook/picker')return {};
 const rows=[];
 for(const b of document.querySelectorAll('button')){
  if(b.innerText.trim()!=='수정'||b.disabled||!b.getClientRects().length)continue;
  let row=b.parentElement;
  while(row&&row!==document.body&&!/010[- ]?[0-9]{4}[- ]?[0-9]{4}/.test(row.innerText))row=row.parentElement;
  const phones=row?.innerText.match(/010[- ]?[0-9]{4}[- ]?[0-9]{4}/g);
  if(row&&row!==document.body&&phones?.length===1&&!row.innerText.includes('기본배송지')&&!row.innerText.includes('기본 배송지')&&!b.form&&!b.closest('form'))rows.push({b,phone:phones[0]});
 }
 if(!index)return {phones:rows.map(r=>r.phone)};
 if(rows[index.i]?.phone!==index.phone)return {};
 rows[index.i].b.click();return {opened:true};
}
// Only select an already registered corporate card with an unambiguous issuer,
// masked suffix and lump sum. Never open registration or submit a payment.
async function selectCorporate(cartUrl,issuer,last4){
 if(location.origin!=='https://checkout.coupang.com'||location.href!==cartUrl||
   !/^\/cart\/checkout\/\d+\/?$/.test(location.pathname)||!issuer||issuer==='기타'||!/^\d{4}$/.test(last4))return {};
 const clean=x=>String(x||'').replace(/\s/g,'');
 const matches=()=>{
  const section=clean(document.body.innerText.split('결제수단')[1]?.split('최종 결제 금액')[0]);
  const shown=section.match(/(?:[•●*xX-]{2,}|끝)(\d{4})(?!\d)/g)||[];
  return section.includes('법인카드')&&section.includes(issuer)&&section.includes('일시불')&&
   shown.length===1&&shown[0].endsWith(last4);
 };
 const cards=[...document.querySelectorAll('input[type=radio]')].filter(r=>
  [...r.labels||[]].some(l=>l.getClientRects().length&&clean(l.innerText)==='법인카드'));
 if(cards.length!==1||cards[0].disabled||cards[0].closest('a,button,form,[aria-disabled=true]'))return {};
 const card=cards[0];
 if(!card.checked)card.click();
 await new Promise(r=>setTimeout(r,700));
 return {ok:location.href===cartUrl&&card.isConnected&&card.checked&&matches()};
}
async function moneyOnly(cartUrl){
 if(location.origin!=='https://checkout.coupang.com'||(cartUrl?cartUrl!==location.href||!/^\/cart\/checkout\/\d+\/?$/.test(location.pathname):!/^\/direct\/checkout\/\d+\/?$/.test(location.pathname)))return {};
 // The expanded money panel displays its balance below the cashback badge.
 const payment=document.body.innerText.split(/결제수단\s*구매안전 서비스/)[1]?.split(/법인카드|다른 결제 수단|현금영수증|최종 결제 금액/)[0]?.replace(/\s/g,'')||'';
 if(/^\uFFFC*쿠페이머니(?:최대캐시적립)?:?[\d,]+원/.test(payment)&&payment.includes('잔액이부족할경우')&&
    payment.includes('쿠페이머니충전계좌')&&!/원터치\s*결제/.test(document.body.innerText))return {note:'쿠페이머니 선택됨'};
 const radios=[...document.querySelectorAll('input[type=radio]')].filter(el=>{
  const labels=[...(el.labels||[])].map(l=>l.innerText);
  labels.push(el.parentElement?.innerText);
  return labels.some(t=>/^쿠페이머니(:?[\d,]+원)?$/.test((t||'').replace(/\s/g,'')));
 });
 if(!radios.length){
  const targets=[...document.querySelectorAll('span,div,label')].filter(e=>e.getClientRects().length&&
   /^쿠페이머니$/.test(e.innerText.replace(/\s/g,''))&&!e.closest('button,a,form,[role=button]')&&
   ![...e.children].some(c=>c.innerText?.replace(/\s/g,'')==='쿠페이머니'));
  if(targets.length===1&&!/원터치\s*결제/.test(document.body.innerText)){
   let el=targets[0];
   for(let n=0;el&&n<6;n++,el=el.parentElement){
    if(!/^쿠페이머니:[\d,]+원(최대캐시적립)?$/.test(el.innerText.replace(/\s/g,'')))continue;
    if(el.querySelector('button,a,form')||el.closest('[aria-disabled=true]'))break;
    const inputs=el.querySelectorAll('input[type=radio]');
    if(inputs.length===1){radios.push(inputs[0]);break;}
    if(el.closest('button,a,form,[role=button],[aria-disabled=true],[inert]')||el.querySelector('input,select,[role=button]'))break;
    const summary=()=>document.body.innerText.split('결제수단')[1]?.split('최종 결제 금액')[0]?.replace(/\s/g,'')||'';
    const selected=()=>el.isConnected&&(el.matches('[aria-checked=true],[aria-selected=true]')||
     !!el.querySelector('[aria-checked=true],[aria-selected=true]')||
     (/쿠페이머니/.test(summary())&&!/일시불결제만가능/.test(summary())&&/부족한금액|부족금액|충전수단|충전계좌|결제후잔액|충전하기|자동충전|충전금액/.test(summary())));
    if(selected())return {note:'쿠페이머니 선택됨'};
    const before=summary();
    const label=targets[0];
    label.scrollIntoView({block:'center',behavior:'instant'});
    const rect=label.getBoundingClientRect();
    // Coupang uses a separate sibling circle. Limit clicks to its small, aligned box.
    const circle=document.elementFromPoint(rect.left-17,rect.top+rect.height/2);
    let parent=el;
    for(let i=0;i<4&&!parent.contains(circle);i++)parent=parent.parentElement||parent;
    const safe=parent.contains(circle)&&/^쿠페이머니:[\d,]+원(최대캐시적립)?$/.test(parent.innerText.replace(/\s/g,''))&&
     !parent.querySelector('a,button,input,select,form')&&!parent.closest('button,form,a,[aria-disabled=true],[inert]');
    let icon=circle;
    while(safe&&icon&&icon!==parent&&icon.getBoundingClientRect().width<14)icon=icon.parentElement;
    const box=icon?.getBoundingClientRect();
    if(!safe||!box||box.width<14||box.width>30||box.height<14||box.height>30||
      box.right>rect.left+1||icon.innerText?.trim()||!icon.click||icon.closest('a,button,[aria-disabled=true],[role=button]'))
     return {note:'쿠페이머니 선택 표시 확인 필요'};
    icon.click();
    await new Promise(resolve=>setTimeout(resolve,900));
    if(selected()||(/일시불결제만가능/.test(before)&&!summary().includes('일시불결제만가능')&&
      summary().includes('쿠페이머니')&&summary().includes('법인카드')&&!document.querySelector('#react-select-2-input')))return {note:'쿠페이머니 선택됨'};
    if(before===summary()&&/^쿠페이머니:0원/.test(el.innerText.replace(/\s/g,'')))return {note:'쿠페이머니 잔액 0원 · 충전 및 결제 안 함'};
    return {note:'쿠페이머니 선택 상태 확인 필요'};
    return {note:'쿠페이머니 선택란 확인 필요'};
   }
  }
 }
 if(radios.length!==1)return {note:'쿠페이머니 선택란 확인 필요'};
 const r=radios[0];
 if(!r.checked&&!r.disabled&&r.getAttribute('aria-disabled')!=='true'&&
   !r.closest('button,a,[role=button]')&&!/원터치\s*결제/.test(document.body.innerText))r.click();
 return {note:r.checked?'쿠페이머니 선택됨':r.disabled?'쿠페이머니 비활성':'쿠페이머니 미선택'};
}
async function finishDirect(center,id,p,first,amount,fresh,reviewOnly=false,expectedCost,approve){
 const j=first.job,line=first.items[0],key='prepared-'+j.id;
 const show=note=>inject(center,first.preview?displayFollowing:displayWatch,j.order_no+' · '+note);
 const spec={quantity:line.quantity,cost:expectedCost,name:line.product_name,option:line.option_value,amount,vendor:line.pi_ii_vi.split('_').pop()};
 if(first.cart){
  if(!first.preview||!first.pairPreview||!reviewOnly||!first.shop||!first.moneyReview&&!first.cardReview)return {ready:false};
  spec.cart=first.cart;spec.option=first.cart.lines.length+'품목';
 }
 let step='주문서 재확인';
 try{
  const check=async()=>{
   await fresh();
   if(!await remembered(p))throw Error();
   let r;
   for(let n=0;n<(first.pairPreview?10:1);n++){
    r=await inject(id,directPage,spec,'verify');
    if(r.cost)break;
    await delay(300);
   }
   if(!r.cost){step=r.error;throw Error();}
   spec.cost=r.cost;
  };
  await check();
  if(approve&&!await approve(spec.cost))throw Error();
  const money=!!first.moneyReview||first.payment?.preferred==='MONEY';
  const shop=first.shop||j.shop;
  let number='';
  const certificate=async()=> (await inject(center,request,'expenseNumber',{shop,profile:p.id,job:j.id,order:j.order_no})).certificate;
  let registered=first.registered;
  if(first.pairPreview)number=businessId(registered?.registration);
  if(money&&shop&&!first.pairPreview){
   step='발주 사업자등록번호';
   registered=await certificate().catch(()=>null);
   number=businessId(registered?.registration);
  }
  if(shop){
   step='결제 전 배송지·증빙 보호';
   if(!(await inject(id,installPurchaseCheck,j.order_no,first.delivery,money,number,!!first.pairPreview,first.cart?.url||null)).ok)throw Error();
  }
  if(money&&!number)return show('사업자등록번호 미등록 또는 조회 실패 · 결제 준비 중지');
  let funding='';
  if(money){
   step='쿠페이머니 확인';
   funding=(await inject(id,moneyOnly,first.cart?.url||null)).note||'쿠페이머니 확인 필요';
   step=funding;
   if(funding!=='쿠페이머니 선택됨')throw Error();
   await show(funding+' · 배송지 준비 중');
   await delay(600);await check();
  }
  if(first.cardReview){
   step='법인카드·카드사·끝 4자리·일시불';
   const {issuer,last4}=first.cardReview;
   if(!first.cart||money||!(await inject(id,selectCorporate,first.cart.url,issuer,last4)).ok)throw Error();
   funding='법인카드 일시불 선택됨';
   await check();
  }
  let expenseStatus='';
  if(first.pairPreview&&money){
   step='현금영수증 입력 창';
   if(!(await inject(id,openExpenseForm,j.order_no)).ok)throw Error();
   step='사업자 지출증빙 정보';
   const prepared=await inject(id,fillExpenseForm,j.order_no);
   if(!prepared.ok){step=prepared.note||step;throw Error();}
   await check();
   const expenseResult=await inject(id,applyExpense,j.order_no);
   if(!expenseResult.ok){step=expenseResult.note||step;throw Error();}
   expenseStatus=expenseResult.note;
   await show(expenseStatus+' · 배송지 준비 중');
   await check();
  }
  if(!reviewOnly)await chrome.storage.local.set({[key]:'checkout'});
  const frame=async()=>{
   const rows=await chrome.scripting.executeScript({target:{tabId:id,allFrames:true},func:()=>{
    if(location.origin==='https://id.coupang.com'&&/^\/addressbook\/(picker|new|[0-9]+\/edit)$/.test(location.pathname))return location.pathname;
   }});
   const visible=rows.filter(r=>r.frameId&&r.documentId&&r.result);
   if(visible.length>1)throw Error();
   return visible[0];
  };
  const run=async(f,func,...args)=>{
   const [r]=await chrome.scripting.executeScript({target:{tabId:id,documentIds:[f.documentId]},func,args});
   if(!r?.result)throw Error();
   return r.result;
  };
  const waitFrame=async(path)=>{
   for(let n=0;n<24;n++){await delay(350);const f=await frame();if(f?.result===path)return f;}
   throw Error();
  };
  let sub=await frame();
  if(sub){step='이미 열린 배송지 양식 검토';throw Error();}
  step='전용 배송지 설정';
  const slot=first.preview||first.pairPreview?null:await deliverySlot(p);
  if(slot&&(!/^[0-9]+$/.test(slot.id)||!slot.tags?.length))throw Error();
  const path=slot?'/addressbook/'+slot.id+'/edit':'/addressbook/new';
  let priorTag,nextTag;
  if(!sub){
   step='배송지 변경 화면 열기';
   const changed=await inject(id,directPage,spec,'change');
   if(changed.error){step=changed.error;throw Error();}
   sub=await waitFrame('/addressbook/picker');
  }
  if(sub.result==='/addressbook/picker'){
   step='배송지 목록 열기 전 주문 대조';
   await check();
   step='배송지 목록 로딩';
   for(let i=0;i<24;i++){
    const ready=await run(sub,()=>({ready:Array.from(document.querySelectorAll('button,a,[role="button"]')).some(b=>b.innerText?.includes('배송지 추가'))}));
    if(ready.ready)break;
    await delay(250);
   }
   let pick;
   if(slot){
    step='전용 배송지 목록 대조';
    const {phones}=await run(sub,editSlot);
    const tags=await Promise.all(phones.map(phoneTag));
    const matches=tags.map((tag,i)=>slot.tags.includes(tag)?i:-1).filter(i=>i>=0);
    if(matches.length!==1)throw Error();
    const i=matches[0];
    priorTag=tags[i];nextTag=await phoneTag(first.delivery.phone);
    pick=await run(sub,editSlot,{i,phone:phones[i]});
   }else{
    step='배송지 추가 버튼';
    pick=await run(sub,addressPicker);
   }
   if(!pick.opened){step=pick.error||step;throw Error();}
   step=slot?'전용 배송지 고유번호':'새 배송지 화면 연결';
   sub=await waitFrame(path);
  }
  await check();
  step=slot?'전용 배송지 수정':'새 배송지 입력';
  if((await run(sub,addressPickerCheck,path)).form!==true)throw Error();
  for(let i=0;i<24;i++){
   const ready=await run(sub,()=>({ready:!!document.querySelector('#addressBookRecipient,#addressbookRecipient,input[name="recipientName"]')}));
   if(ready.ready)break;
   await delay(250);
  }
  await check();
  if(!first.preview&&!first.pairPreview&&JSON.stringify(await deliverySlot(p))!==JSON.stringify(slot)||slot&&!priorTag)throw Error();
  const {entry:providedEntry,...delivery}=first.delivery;
  const entry=providedEntry??{mode:'open'};
  const road=String(delivery.receiver_address1||'').replace(/^경기\s+/,'경기도 ').match(/^(.+(?:대로|로|길)\s+\d+(?:-\d+)?)\s+(\S+아파트)$/);
  if(road){
   delivery.receiver_address1=road[1];
   if(!delivery.receiver_address2?.includes(road[2]))delivery.receiver_address2=road[2]+' '+(delivery.receiver_address2||'');
  }
  const done=await run(sub,prepare,{mall:p.mall,delivery,slotId:slot?.id});
  if(!done.ok){step=done.message||step;throw Error();}
  await check();
  if(slot&&!first.pairPreview)await chrome.storage.local.set({[slotKey(p)]:{id:slot.id,tags:[...new Set([priorTag,nextTag])]}});
  if(!first.pairPreview)await chrome.storage.local.set({[key]:'review'});
  let memoNote='';
  if(first.moneyReview||entry||money||first.delivery.delivery_memo||shop){
   const door=/^(?:문앞|infrontofthedoor|atthedoor|leav(e|eit)atthedoor)$/i.test(String(first.delivery.delivery_memo||'').replace(/\s/g,''));
   let memo='배송메모 확인 필요';
   if(door){
    const result=await run(sub,async entry=>{
     const picker=()=>[...document.querySelectorAll('iframe')].find(f=>f.getClientRects().length&&f.contentDocument?.location.pathname==='/deliverypreferences/picker')?.contentDocument;
     if(!picker()){
      const all=[...document.querySelectorAll('a[role=button]')].filter(e=>e.getClientRects().length&&[e.title,e.innerText,e.textContent,e.getAttribute('aria-label')].some(v=>v?.replace(/\s/g,'')==='배송요청사항'));
      const el=all[0];
      if(all.length!==1||!el.getAttribute('href')?.startsWith('#')||el.origin!==location.origin||el.pathname!==location.pathname)return {};
      el.click();
     }
     for(let i=0;i<30;i++){
      const doc=picker();
      const labels=[...(doc?.querySelectorAll('label,[role=radio]')||[])].filter(e=>e.getClientRects().length&&e.textContent.replace(/\s/g,'')==='문앞');
      if(labels.length===1){
       const el=labels[0], chosen=()=>el.matches('[aria-checked=true]')||el.querySelector('input[type=radio]:checked')||el.control?.checked;
       if(!chosen()&&!el.control?.disabled&&el.getAttribute('aria-disabled')!=='true')el.click();
       await new Promise(r=>setTimeout(r,300));
       if(!chosen()||picker()!==doc)return {};
       if(!entry)return {ok:true};
       const title=doc.getElementById('lobby-title');
       const area=title?.closest('section,[role=region]')||title?.parentElement;
       if(!area)return {ok:true};
       const expected=entry.mode==='open'?'비밀번호없이출입가능해요':entry.mode==='code'?'공동현관번호':'';
       const choices=[...area.querySelectorAll('label,[role=radio]')].filter(x=>x.getClientRects().length&&x.textContent.replace(/\s/g,'')===expected);
       if(!expected||choices.length!==1)return {ok:true};
       const choice=choices[0], selected=()=>choice.matches('[aria-checked=true]')||choice.querySelector('input[type=radio]:checked')||choice.control?.checked;
       if(!selected())choice.click();
       await new Promise(r=>setTimeout(r,350));
       if(!selected()||picker()!==doc||!chosen())return {ok:true};
       if(entry.mode==='open')return {ok:true,access:true};
       const inputs=[...area.querySelectorAll('input')].filter(x=>/^(text|password|tel)$/.test(x.type)&&x.getClientRects().length&&!x.disabled&&!x.readOnly);
       if(inputs.length!==1||!entry.code)return {ok:true};
       const input=inputs[0],win=doc.defaultView;
       if(input.maxLength>0&&entry.code.length>input.maxLength)return {ok:true};
       Object.getOwnPropertyDescriptor(win.HTMLInputElement.prototype,'value').set.call(input,entry.code);
       for(const type of ['input','change'])input.dispatchEvent(new win.Event(type,{bubbles:true}));
       await new Promise(r=>setTimeout(r,300));
       return {ok:true,access:!!(input.isConnected&&input.value===entry.code&&input.validity.valid&&selected()&&chosen()&&picker()===doc)};
      }
      await new Promise(r=>setTimeout(r,150));
     }
     return {};
    },entry||null);
    if(result.ok)memo=result.access?(entry.mode==='open'?'문 앞 · 비밀번호 없이 출입 가능 확인':'문 앞 · 공동현관 입력 확인'):'문 앞 선택 확인 · 공동현관 확인 필요';
   }
   memoNote=' · '+memo;
   if(shop){
    await check();
    if(!door||!memo.startsWith('문 앞')||!memo.endsWith('확인')){
     await show('배송 요청사항 직접 확인 필요 · 결제 금지');return {ready:false};
    }
    const result=await inject(id,function(order){
     const g=globalThis.glomartOrderCheck;
     if(!g||g.order!==order||location.href!==g.url)return {};
     g.filled=true;
     return {ok:true};
    },j.order_no);
    if(!result.ok)throw Error();
   }
   if(first.pairPreview){
    await check();
    await show(spec.option+' · '+spec.cost+'원 · 배송지 입력 완료 · '+memo+' · '+funding+' · '+expenseStatus+' · 시험 결제 금지');
    return {ready:money?funding==='쿠페이머니 선택됨'&&!!expenseStatus:funding==='법인카드 일시불 선택됨',spec};
   }
   if(money){
    step='배송지 저장 후 현금영수증 신청';
    await show('이번 배송지를 저장하고 선택하세요. 현금영수증 지출증빙 확인 전 결제 금지');
    for(let n=0;n<90&&await frame();n++)await delay(1000);
    if(await frame())return {ready:false};
    await check();
    if(JSON.stringify(await certificate())!==JSON.stringify(registered))throw Error();
    if(!(await inject(id,openExpenseForm,j.order_no)).ok||!(await inject(id,fillExpenseForm,j.order_no)).ok)throw Error();
    await check();
    const receipt=await inject(id,applyExpense,j.order_no);
    if(!receipt.ok){step=receipt.note||'지출증빙 신청 결과';throw Error();}
    await check();
   }
   if(!money&&(first.moneyReview||memo.includes('필요')))return show(spec.option+' · '+spec.cost+'원 · 배송지 입력 완료 · '+memo+' · '+funding+' · 저장 및 결제 안 함');
  }
  if(!first.preview)await bindPaidTab(center,id,p,j,spec.cost);
  if(money)return show('지출증빙 신청 선택 확인 · 배송지 및 결제금액 최종 확인');
  return show(spec.option+' · '+spec.cost.toLocaleString('ko-KR')+'원 · 배송지 입력 완료'+memoNote+' · 저장 및 결제 안 함');
 }catch(e){if(first.cart)throw Error(step+' · '+(['작업 탭 변경','배송·증빙 변경','주문서 또는 계정 변경','배정 또는 주문 변경'].includes(e.message)?e.message:'확인 필요'));return show('중지 · '+step+' 확인 필요 · 저장 및 결제 안 함');}
}
function addressPickerCheck(path){
 return {form:location.origin==='https://id.coupang.com'&&location.pathname===path};
}
