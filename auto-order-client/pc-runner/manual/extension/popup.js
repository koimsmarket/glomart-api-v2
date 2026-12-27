'use strict';
const base='https://biz.glomart.kr';
const statusLine=document.querySelector('#status'),actions=document.querySelector('#actions');
function requireOk(ok,msg){if(!ok)throw Error(msg);}
async function current(profileOnly=false){
 const pages=await chrome.tabs.query({url:base+'/dispatch/*'});
 requireOk(pages.length===1,'이 프로필에 발주 화면을 하나만 열고 작업을 맡아 주세요.');
 const [{result}]=await chrome.scripting.executeScript({target:{tabId:pages[0].id},func:async expected=>{
  if(location.origin!==expected||location.pathname!=='/dispatch/')return null;
  const r=await fetch('/api/dispatch/view',{method:'POST',headers:{'Content-Type':'application/json'},body:'{}',cache:'no-store',redirect:'error'});
  if(r.status===401)return {expired:true};
  if(!r.ok)return null;
  const data=await r.json();
  const requested=new URL(location.href).searchParams.get('profile');
  if(requested && requested!==String(data.profile?.id))return null;
  const params=new URL(location.href).searchParams;
  if(params.has('order') && (!requested || data.job?.order_no!==params.get('order') || data.profile?.mall!==params.get('mall')))return null;
  if(new URL(location.href).searchParams.get('demo')==='1'){
   if(data.job||data.shop!=='AG000001'||data.profile?.mall!=='CPKR'||!requested)return null;
   return {profile:data.profile,shop:data.shop,job:{id:'demo',order_no:'시험용 · 저장 및 결제 금지',state:'CHECKING'},
    items:[{pi_ii_vi:'6842189519_42802322_91591585794',product_name:'쿠팡 상품 시험',quantity:1}],
    delivery:{receiver_name:'발주테스트',phone:'01000000000',receiver_zipcode:'04524',receiver_address1:'서울특별시 중구 세종대로 110',receiver_address2:'입력시험 저장금지'}};
  }
  return data;
 },args:[base]});
 requireOk(!result?.expired,'발주 로그인이 만료되었습니다. 글로마트 발주 화면에서 다시 로그인하세요.');
 if(profileOnly&&result?.profile)return result;
 requireOk(result?.job?.state==='CHECKING'&&result.delivery&&result.items?.length,'담당 작업과 권한, 취소 상태를 확인하세요. 결제 확인 단계에서는 실행할 수 없습니다.');
 return result;
}
function button(text,fn){
 const b=document.createElement('button');b.textContent=text;actions.append(b);
 b.onclick=async()=>{
  for(const el of actions.querySelectorAll('button'))el.disabled=true;
  statusLine.textContent='진행 중입니다. 이 창을 열어 두세요.';
  try{await fn();}catch(e){statusLine.textContent=e.message;}
  finally{for(const el of actions.querySelectorAll('button'))el.disabled=false;}
 };
}
async function run(tabId,spec,allowOption=false){
 const [out]=await chrome.scripting.executeScript({target:{tabId},func:prepare,args:[spec]});
 if(allowOption && spec.entryOnly && out?.result?.optionUrl)return out.result.optionUrl;
 requireOk(out?.result?.ok,out?.result?.message||'화면을 확인하세요.');
 statusLine.textContent=out.result.message;
}
async function checkAccount(p,confirm=false){
 const [tab]=await chrome.tabs.query({active:true,currentWindow:true});
 requireOk(tab?.url?.startsWith('https://www.coupang.com/'),'쿠팡 상품 탭에서 확인하세요.');
 const [r]=await chrome.scripting.executeScript({target:{tabId:tab.id},func:coupangSession,args:[p.login]});
 const state=await accountState(p,r?.result||'unknown',confirm);
 statusLine.textContent=sessionText[state];
 return state;
}
async function init(){
 const data=await current(true),{profile:p,job:j}=data;
 requireOk(p,'전용 Chrome에서 발주센터에 로그인하세요.');
 if(p.mall==='CPKR'){
  const recheck=async()=>{
   const now=await current(true);
   requireOk(profileKey(now.profile)===profileKey(p)&&data.shop===now.shop,'등록 프로필이 변경되었습니다.');
  };
  const known=await remembered(p);
  const [currentTab]=await chrome.tabs.query({active:true,currentWindow:true});
  if(currentTab?.url?.startsWith('https://www.coupang.com/vp/products/')&&j?.state==='CHECKING'){
   const [probe]=await chrome.scripting.executeScript({target:{tabId:currentTab.id},func:checkoutStep,args:[{mall:'CPKR'},'inspect','',false]});
   const note=document.createElement('p');
   note.textContent=probe?.result?.note||'주문서 이동 버튼 확인 불가';
   document.querySelector('#info').after(note);
  }
  document.querySelector('#info').textContent=[data.shop,p.pc,p.profile,p.login].join(' · ');
  statusLine.textContent=known?'이 프로필의 로그인 확인 유지 중':'쿠팡 로그인 ID가 위 계정과 일치할 때만 확인하세요.';
  if(data.shopRunner&&currentTab?.url?.startsWith('https://www.coupang.com/')){
   const args={multiList:true,profile:String(p.id)};
   const found=await chrome.runtime.sendMessage(args);
   for(const o of found?.list||[])button(o.order+' · 상세 링크 점검 (조회만)',async()=>{
    await recheck();
    const r=await chrome.runtime.sendMessage({...args,order:o.order,inspectLinks:true});
    statusLine.textContent=r?.note||'링크 확인 필요';
   });
   for(const o of found?.list||[])for(const clearTest of [false,true])button(o.order+' · '+o.n+(clearTest?'품목 · 이 주문 시험 상품 비우고 다시 담기 (결제 금지)':'품목 일괄 주문서 시험 (결제 금지)'),async()=>{
    await recheck();
    const r=await chrome.runtime.sendMessage({...args,order:o.order,clearTest});
    statusLine.textContent=r?.note||'실행센터 확인';
   });
  }
  if(j?.state==='CHECKING'&&currentTab?.url?.startsWith('https://www.coupang.com/')){
   button('현재 주문과 대기 1건 · 배송지 및 지출증빙 시험 (결제 금지)',async()=>{
    await recheck();
    requireOk(['matched','signed'].includes(await checkAccount(p)),'쿠팡 로그인 상태 확인 필요');
    const res=await chrome.runtime.sendMessage({moneyReview:true,job:String(j.id),profile:String(p.id)});
    statusLine.textContent=res?.note||'실행센터를 확인하세요.';
   });
  }
  if(!known)button('현재 로그인 ID가 '+p.login+'임을 확인',async()=>{
   await recheck();await checkAccount(p,true);
  });
  button('현재 쿠팡 탭 로그인 상태 확인',async()=>{await recheck();await checkAccount(p);});
  if(data.shopRunner)document.querySelector('#info').append(' · 지출증빙 등록은 발주 실행센터 → 사업자등록번호');
  if(known){
   const slot=await deliverySlot(p);
   if(currentTab?.url?.startsWith('https://checkout.coupang.com/direct/checkout/')&&!slot){
    const inspect=async()=>{
     const rows=await chrome.scripting.executeScript({target:{tabId:currentTab.id,allFrames:true},func:()=>{
      const match=location.pathname.match(/^[/]addressbook[/]([0-9]+)[/]edit$/);
      if(location.origin!=='https://id.coupang.com'||!match)return;
      const boxes=document.querySelectorAll('input[type=checkbox],[role=checkbox]');
      if(!boxes.length||Array.from(boxes).some(b=>b.checked||b.getAttribute('aria-checked')==='true'))return;
      return {id:match[1],name:document.querySelector('#addressbookRecipient')?.value,phone:document.querySelector('#addressbookCellphone')?.value};
     }});
     const valid=rows.filter(r=>r.frameId&&r.result?.name&&r.result.phone);
     return valid.length===1?valid[0].result:null;
    };
    const entry=await inspect();
    if(entry)button('발주 전용 배송지 지정 · '+entry.name+' · 끝번호 '+entry.id.slice(-4)+' (PC에만 연결)',async()=>{
     await recheck();
     requireOk(await remembered(p)&&!await deliverySlot(p)&&JSON.stringify(await inspect())===JSON.stringify(entry),'배송지와 계정 재확인 필요');
     await chrome.storage.local.set({[slotKey(p)]:{id:entry.id,tags:[await phoneTag(entry.phone)]}});
     statusLine.textContent='발주 전용 배송지 연결 완료 · 쿠팡 변경 없음';
    });
   }
   if(slot)document.querySelector('#info').textContent+=' · 전용 배송지 …'+slot.id.slice(-4);

   const [tab]=await chrome.tabs.query({active:true,currentWindow:true});
   if(tab?.url?.startsWith(base+'/dispatch/')&&j?.state==='CHECKING'&&!data.automation?.held){
    const existing=await chrome.tabs.query({url:'https://checkout.coupang.com/direct/checkout/*'});
    const [check]=await chrome.scripting.executeScript({target:{tabId:tab.id},func:async (order,resume)=>{
     if(!resume)return null;
     const r=await fetch('/api/dispatch/orders',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({filter:'ACTIVE',query:order}),cache:'no-store',redirect:'error'});
     return r.ok?(await r.json()).orders.find(x=>x.order_no===order&&x.mall_code==='CPKR'):null;
    },args:[j.order_no,existing.length<=1]});
    const row=check?.result;
    if(row?.products?.length===1&&Number(row.products[0].quantity)===1){
     const line=row.products[0],amount=Number(row.total_payment_price);
     button(j.order_no+' · '+line.option+' · '+amount.toLocaleString('ko-KR')+'원 한도 · '+(slot?'전용 배송지 수정 · ':'')+(existing.length?'열린 주문서 검증 후 배송지 입력':'상품부터 다시 시작 · 배송지 입력')+' (저장·결제 없음)',async()=>{
      await recheck();
      statusLine.textContent=await chrome.runtime.sendMessage({addressOnly:{fromProduct:existing.length===0,resumeJob:String(j.id),order:j.order_no,amount,profile:p,center:tab.id,line}});
     });
    }
   }
   if(tab?.url?.startsWith(base+'/dispatch/')){
    const field=document.createElement('input');
    field.placeholder='자동 대기할 주문번호';field.style.width='95%';
    actions.append(field);
    button('이 주문만 5분간 배정 대기 · 가격 초과 시 자동 중지 및 취소 안내 · 결제 없음',async()=>{
     const order=field.value.trim();
     requireOk(/^\d{8}-A\d{7}$/.test(order),'주문번호를 확인하세요.');
     await recheck();
     statusLine.textContent=await chrome.runtime.sendMessage({watch:{order,profile:p,center:tab.id}});
    });
    const [res]=await chrome.scripting.executeScript({target:{tabId:tab.id},func:async()=>{
     const r=await fetch('/api/dispatch/orders',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({filter:'PENDING'}),cache:'no-store',redirect:'error'});
     return r.ok?(await r.json()).orders:[];
    }});
    for(const o of res.result||[])if(o.mall_code==='CPKR'&&o.products?.length===1){
     const amount=Number(o.total_payment_price);
     const line=o.products[0];
     if(Number(line.quantity)===1&&/^\s*\d+(?:\.\d+)?\s*(?:kg|g)\s*[×xX*]\s*1개\s*$/i.test(line.option)){
      button(o.order_no+' · '+line.name+' · 선택 '+line.option+' · '+amount.toLocaleString('ko-KR')+'원 한도 · 배송지 입력까지만 자동 진행 (저장·결제 안 함)',async()=>{
       await recheck();
       statusLine.textContent=await chrome.runtime.sendMessage({addressOnly:{order:o.order_no,amount,profile:p,center:tab.id,line}});
      });
     }
     button(o.order_no+' · '+o.products[0].name+' · '+amount.toLocaleString('ko-KR')+'원 · 가격 검사 (초과 시 취소 안내 발송)',async()=>{
      await recheck();
      statusLine.textContent=await chrome.runtime.sendMessage({preflight:{order:o.order_no,amount,profile:p}});
     });
    }
   }
   if(tab?.url?.startsWith('https://www.coupang.com/vp/products/')){
    const notice=document.createElement('p');
    notice.style.whiteSpace='pre-line';
    document.querySelector('#info').after(notice);
    notice.textContent='현재 상품 · 수량별 가격 자동 비교 중…';
    const guard=async()=>{
     await recheck();
     requireOk(await remembered(p),'계정 확인 필요');
     const [r]=await chrome.scripting.executeScript({target:{tabId:tab.id},func:coupangSession,args:[p.login]});
     requireOk(await accountState(p,r?.result)==='matched','계정 확인 필요');
    };
    guard().then(()=>chrome.runtime.sendMessage({preview:tab.id,profile:p})).then(msg=>notice.textContent=msg)
     .catch(()=>notice.textContent='현재 상품의 규격과 가격을 확인할 수 없습니다.');
   }
  }
  if(known)button('로그인 확인 해제',async()=>{
   await chrome.storage.session.remove(proofKey);statusLine.textContent='확인 해제됨';
  });
 }
 if(data.automation?.held){statusLine.textContent=data.automation.note;return;}
 if(!j||j.state!=='CHECKING'||!data.delivery||!data.items?.length)return;
 const key='work-v2-'+p.id+'-'+j.id;
 const signature=item=>JSON.stringify([p.login,item.product_url,item.pi_ii_vi,item.source_uid,item.quantity,item.option_name,item.option_value]);
 const fresh=async()=>{
  const now=await current();
  requireOk(!now.automation?.held,'발주가 보류되었습니다.');
  requireOk(now.job.id===j.id && now.profile.id===p.id && now.profile.login===p.login && JSON.stringify(now.items)===JSON.stringify(data.items),'작업이 변경됐습니다. 다시 여세요.');
  return now;
 };
 document.querySelector('#info').textContent=[data.shop,p.pc,p.profile,p.login,j.order_no].join(' · ');
 if(p.mall!=='CPKR')statusLine.textContent='공급처 계정이 일치할 때만 진행하세요.';

 for(const [idx,item] of data.items.entries()){
  button([idx+1,item.product_name,item.option_value,item.quantity+'개'].filter(Boolean).join(' · '),async()=>{
   await fresh();
   if(p.mall==='CPKR')requireOk(await remembered(p),'쿠팡 상품 탭에서 먼저 계정을 확인하세요.');
   const spec=productSpec(p.mall,item);
   const tab={id:await chrome.runtime.sendMessage({openProduct:{profile:p,item}})};
   requireOk(Number.isInteger(tab.id),'기존 발주 탭과 주문서를 확인하세요.');
   for(let i=0;i<75;i++){
    await new Promise(resolve=>setTimeout(resolve,200));
    const state=await chrome.tabs.get(tab.id);
    if(state.status==='complete'&&state.url?.startsWith('https://'))break;
   }
   await fresh();
   const next=await run(tab.id,spec,true);
   if(next){
    const u=new URL(next);
    requireOk(u.origin==='https://www.coupang.com'&&!u.username&&!u.password&&u.pathname.replace(/\/$/,'')==='/vp/products/'+spec.product&&
     u.searchParams.getAll('itemId').join(',')===spec.id&&u.searchParams.getAll('vendorItemId').join(',')===spec.vendor,'주문한 옵션과 링크가 일치하지 않습니다.');
    await fresh();
    await chrome.tabs.update(tab.id,{url:next});
    for(let n=0;n<75;n++){
     await new Promise(r=>setTimeout(r,200));
     const state=await chrome.tabs.get(tab.id);
     if(state.status==='complete' && state.url===next)break;
    }
    await fresh();
    await run(tab.id,spec);
   }
   const done=(await chrome.storage.session.get(key))[key]||{};
   done[idx]=signature(item);
   await chrome.storage.session.set({[key]:done});
   await chrome.tabs.update(tab.id,{active:true});
  });
 }
 if(p.mall==='CPKR'&&await deliverySlot(p))return;
 button('현재 주문서의 새 배송지 입력',async()=>{
  const done=(await chrome.storage.session.get(key))[key]||{};
  requireOk(data.items.every((item,i)=>done[i]===signature(item)),'먼저 모든 상품을 준비해 주세요.');
  const [tab]=await chrome.tabs.query({active:true,currentWindow:true});
  requireOk(tab && confirm(j.id==='demo'?'가상 수령 정보로 시험합니다. 새 배송지 화면이며 저장이나 결제를 하지 않음을 확인하세요.':'공급처 로그인 ID와 전체 상품·옵션·수량 및 배송 대상 주문을 직접 대조했습니까? 현재 새 배송지 양식에 수령 정보를 입력합니다.'),'입력을 중지했습니다.');
  const now=await fresh();
  if(p.mall==='CPKR')requireOk(await remembered(p),'쿠팡 로그인 확인이 필요합니다.');
  await run(tab.id,{mall:p.mall,delivery:now.delivery});
 });
}
init().catch(e=>statusLine.textContent=e.message);
