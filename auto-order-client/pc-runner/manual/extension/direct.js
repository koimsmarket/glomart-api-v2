// Runs only on an existing direct checkout. No submission or payment action.
function directPage(order,action){
 const count=Number(order.quantity??1);if(!Number.isSafeInteger(count)||count<1)return {error:'주문 수량'};
 const url=new URL(location.href),tidy=s=>String(s||'').replace(/\s+/g,'').toLowerCase();
 if(url.origin!=='https://checkout.coupang.com'||!/^\/direct\/checkout\/\d+\/?$/.test(url.pathname)||
    url.searchParams.getAll('item[]').join(',')!==order.vendor+':'+count)return {error:'주문서 판매 옵션'};
 const lines=document.body.innerText.split('\n').map(tidy).filter(Boolean);
 const amounts=lines.filter((v,i)=>lines[i-1]==='총결제금액'&&/^\d[\d,]*원$/.test(v));
 const cost=Number(amounts[0]?.replace(/[^\d]/g,''));
 const name=tidy(order.name).replace(/,1개,\d+(?:\.\d+)?(?:kg|g)$/,'');
 const opt=tidy(order.option).match(/^(\d+(?:\.\d+)?(?:kg|g))[×x*]([1-9]\d*개)$/);
 const titles=lines.filter(l=>opt?[name+','+opt[2]+','+opt[1],name+','+opt[1]+','+opt[2]].includes(l):
  !!order.option&&l===name+','+tidy(order.option).replace('×',','));
 if(!Number.isSafeInteger(order.amount)||!name||titles.length!==1||lines.filter(v=>/^수량\d+개/.test(v)).length!==1||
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
async function finishDirect(center,id,p,first,amount,fresh,reviewOnly=false,expectedCost,approve){
 const j=first.job,line=first.items[0],key='prepared-'+j.id;
 const show=note=>inject(center,first.preview?displayFollowing:displayWatch,j.order_no+' · '+note);
 const spec={quantity:line.quantity,cost:expectedCost,name:line.product_name,option:line.option_value,amount,vendor:line.pi_ii_vi.split('_').pop()};
 let step='주문서 재확인';
 try{
  const check=async()=>{
   await fresh();
   if(!await remembered(p))throw Error();
   const r=await inject(id,directPage,spec,'verify');
   if(!r.cost){step=r.error;throw Error();}
   spec.cost=r.cost;
  };
  await check();
  if(approve&&!await approve(spec.cost))throw Error();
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
  if(reviewOnly&&sub){step='이미 열린 배송지 양식 검토';throw Error();}
  step='전용 배송지 설정';
  const slot=first.preview?null:await deliverySlot(p);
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
   step='배송지 목록 확인';
   await check();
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
   }else pick=await run(sub,addressPicker);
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
  if(!first.preview&&JSON.stringify(await deliverySlot(p))!==JSON.stringify(slot)||slot&&!priorTag)throw Error();
  const done=await run(sub,prepare,{mall:p.mall,delivery:first.delivery,slotId:slot?.id});
  if(!done.ok){step=done.message||step;throw Error();}
  await check();
  if(slot)await chrome.storage.local.set({[slotKey(p)]:{id:slot.id,tags:[...new Set([priorTag,nextTag])]}});
  await chrome.storage.local.set({[key]:'review'});
  if(!first.preview)await bindPaidTab(center,id,p,j,spec.cost);
  return show(spec.option+' · '+spec.cost.toLocaleString('ko-KR')+'원 · 배송지 입력 완료 · 저장 및 결제 안 함');
 }catch{return show('중지 · '+step+' 확인 필요 · 저장 및 결제 안 함');}
}
function addressPickerCheck(path){
 return {form:location.origin==='https://id.coupang.com'&&location.pathname===path};
}
