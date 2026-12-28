'use strict';
importScripts('ledger.js','shipment.js','multi.js','expense.js','direct.js','prepare.js','checkout.js','recovery.js','offer_rules.js','offer_scan.js');
const site='https://biz.glomart.kr';
const delay=ms=>new Promise(r=>setTimeout(r,ms));
let pending=Promise.resolve();
function serial(fn){
 const task=pending.then(fn);
 pending=task.catch(()=>{});
 return task;
}
let watching=false;
function displayWatch(note){
 const box=document.getElementById('gm-auto-watch')||document.createElement('p');
 box.id='gm-auto-watch';box.setAttribute('role','status');box.textContent=note;
 document.body.prepend(box);return true;
}
async function watchAssigned({order,profile:p,center}){
 if(!/^\d{8}-A\d{7}$/.test(order)||!await remembered(p))throw Error();
 const deadline=Date.now()+300000;
 const show=note=>inject(center,displayWatch,note);
 const active=async()=>{
  const tabs=await chrome.tabs.query({url:site+'/dispatch/*'});
  if(tabs.length!==1||tabs[0].id!==center||!await remembered(p))throw Error();
  const view=await inject(center,request,'view',{});
  if(profileKey(view.profile)!==profileKey(p))throw Error();
 };
 await active();
 await show(order+' · 자동 배정 대기 중 · 가격 초과 시 중지 및 취소 안내 · 결제 없음');
 while(Date.now()<deadline){
  await active();
  const {orders}=await inject(center,request,'orders',{query:order,filter:'ALL'});
  const found=orders.filter(o=>o.order_no===order&&o.mall_code==='CPKR');
  if(found.length){
   if(found.length!==1||found[0].stage!=='PENDING'||found[0].products?.length!==1)
    return show(order+' · 자동 검사 대상 아님 · 종료');
   const amount=Number(found[0].total_payment_price);
   if(!Number.isSafeInteger(amount)||amount<=0)throw Error();
   await show(order+' · 배정 감지 · 자동 가격 확인 중');
   const note=await serial(async()=>{
    await active();
    if(Date.now()>=deadline)throw Error();
    return priceOnly({order,profile:p,amount});
   });
   return show(note);
  }
  await delay(6000);
 }
 return show(order+' · 배정 대기 만료');
}
chrome.runtime.onMessage.addListener((msg,sender,respond)=>{
 if(msg.gmPaymentPrompt){
  if(sender.id!==chrome.runtime.id||!sender.tab||!sender.frameId||sender.origin!=='https://rocketpay.coupang.com'||
     new URL(sender.url).pathname!=='/rocketpay/pay/authentication')return;
  const t=sender.tab,u=new URL(t.url);
  if(u.origin!=='https://checkout.coupang.com'||!/^\/direct\/checkout\/[1-9]\d{6,24}$/.test(u.pathname))return;
  attachReceipt(t.id,checkoutNumber(u),true).then(ok=>respond({accepted:!!ok}),()=>respond({accepted:false}));
  return true;
 }
 if(msg.gmTracking)return onTracking(msg,sender,respond);
 if(msg.openProduct&&sender.id===chrome.runtime.id&&!sender.tab&&sender.url===chrome.runtime.getURL('popup.html')){
  serial(async()=>{
   const {profile,item}=msg.openProduct;
   const spec=productSpec(profile.mall,item);
   if(profile.mall==='CPKR'&&!await remembered(profile))throw Error();
   return (await orderTab(profile,spec.url)).id;
  }).then(respond,()=>respond(null));
  return true;
 }
 if(msg.shipment&&sender.id===chrome.runtime.id&&sender.tab&&sender.frameId===0&&sender.origin==='https://mc.coupang.com'){
  const u=new URL(sender.url),{vendor,invoice,item,stage,arrival}=msg.shipment;
  if(u.pathname!=='/ssr/desktop/shiptrack'||u.searchParams.getAll('orderId').join(',')!==vendor||
   u.searchParams.getAll('invoiceNumber').join(',')!==invoice||u.searchParams.getAll('vendorItemIds').join(',')!==item)return false;
  serial(async()=>{
   const tabs=await chrome.tabs.query({url:site+'/dispatch/*'});
   if(!tabs.length)return false;
   const jobs=await inject(tabs[0].id,request,'cardJobs',{});
   if(!jobs.vendors?.includes(vendor))return false;
   const result=await inject(tabs[0].id,request,'runnerShipment',{vendor,invoice,item,stage,arrival});
   return result?.stage===stage;
  }).then(respond,()=>respond(false));return true;
 }
 if(msg.cardTax&&sender.id===chrome.runtime.id&&sender.tab&&sender.frameId===0&&sender.origin==='https://payment.coupang.com'){
  const u=new URL(sender.url),{vendor,taxable,nonTaxable,vat,total}=msg.cardTax;
  if(u.pathname!=='/v2/card-receipt/view'||u.searchParams.getAll('orderId').join(',')!==vendor||u.searchParams.getAll('cancel').join(',')!=='false')return false;
  serial(async()=>{
   const tabs=await chrome.tabs.query({url:site+'/dispatch/*'});
   if(!tabs.length)return false;
   const jobs=await inject(tabs[0].id,request,'cardJobs',{});
   if(!jobs.vendors?.includes(vendor))return false;
   const r=await inject(tabs[0].id,request,'cardTax',{vendor,taxable,nonTaxable,vat,total});
   return r.vendor===vendor&&r.total===total;
  }).then(respond,()=>respond(false));return true;
 }
 if(msg.addressOnly&&sender.id===chrome.runtime.id&&!sender.tab&&sender.url===chrome.runtime.getURL('popup.html')){
  if(watching){respond('다른 작업 진행 중');return false;}
  watching=true;
  serial(()=>addressOnly(msg.addressOnly)).catch(()=>{}).finally(()=>{watching=false;});
  respond('발주센터에서 진행 상황을 확인하세요.');return false;
 }
 if(msg.watch&&sender.id===chrome.runtime.id&&!sender.tab&&sender.url===chrome.runtime.getURL('popup.html')){
  if(watching){respond('이미 배정 대기 중입니다.');return false;}
  watching=true;
  watchAssigned(msg.watch).catch(()=>inject(msg.watch.center,displayWatch,'자동 검사 종료 · 로그인과 주문 상태 확인 필요').catch(()=>{})).finally(()=>{watching=false;});
  respond('발주센터에서 자동 대기 상태를 확인하세요.');return false;
 }
 if(msg.preflight&&sender.id===chrome.runtime.id&&!sender.tab&&sender.url===chrome.runtime.getURL('popup.html')){
  serial(()=>priceOnly(msg.preflight)).then(respond,()=>respond('가격 검사 중지 · 발주센터, 계정 및 주문 상태 확인 필요'));
  return true;
 }
 if(msg.preview&&sender.id===chrome.runtime.id&&!sender.tab&&sender.url===chrome.runtime.getURL('popup.html')){
  serial(async()=>{
   const [tab]=await chrome.tabs.query({active:true,lastFocusedWindow:true});
   if(!tab||tab.id!==msg.preview||!tab.url?.startsWith('https://www.coupang.com/vp/products/'))throw Error();
   return compareForProfile(tab.id,msg.profile,null,async()=>{});
  }).then(respond,()=>respond('현재 상품 비교 보류 · 프로필과 상품을 확인하세요.'));
  return true;
 }
 if(msg.signedOut&&sender.tab&&['https://www.coupang.com','https://order.coupang.com','https://mc.coupang.com'].includes(sender.origin)){
  chrome.storage.session.remove(proofKey).then(()=>respond(true));return true;
 }
 if(msg.multiList===true&&sender.id===chrome.runtime.id&&!sender.tab&&sender.url===chrome.runtime.getURL('popup.html')){
  serial(async()=>{
   const pages=await chrome.tabs.query({url:site+'/dispatch/*'});
   if(pages.length!==1)throw Error();
   const center=pages[0].id;
   const pending=async(runnerLinks=false)=> (await inject(center,request,'orders',{filter:'PENDING',query:msg.order||'',runnerLinks})).orders.filter(o=>o.mall_code==='CPKR'&&o.products?.length>1);
   const view=await inject(center,request,'view',{}),p=view.profile;
   if(!view.shopRunner||p?.mall!=='CPKR'||String(p.id)!==msg.profile)throw Error();
   const list=await pending(!!msg.order);
   if(!msg.order)return {list:list.map(o=>({order:o.order_no,n:o.products.length}))};
   const order=list.find(o=>o.order_no===msg.order);
   if(!order||order.assigned_shop!==view.shop||order.operator_id!==view.id)throw Error();
   if(msg.inspectLinks===true){
    const specs=multiSpecs(order);
    const sources={order:'주문 원본',recovered:'저장본 복원',fallback:'번호 조립'};
    return {note:'링크 점검 · '+specs.map((s,i)=>{
     const u=new URL(s.url);
     const context=['q','rank','searchRank','searchId','sourceType'].some(k=>u.searchParams.get(k));
     return (i+1)+'번 '+sources[order.products[i].link_source]+(context?'(검색 정보 포함)':'')+(s.entryOnly?' → 옵션 대조':'');
    }).join(' / ')};
   }
   const progress=note=>inject(center,displayReview,order.order_no+' · '+note);
   const original=JSON.stringify(order,(k,v)=>['product_url','entry_only','link_source'].includes(k)?undefined:v);
   const guard=async()=>{
    const now=await inject(center,request,'view',{});
    if(profileKey(now.profile)!==profileKey(p)||!now.shopRunner||now.shop!==view.shop||
     JSON.stringify((await pending()).find(o=>o.order_no===msg.order))!==original)throw Error('배정 또는 주문 변경');
   };
   await multiRun(center,p,order,guard,progress,msg.clearTest===true);
   return {note:'일괄 주문서 확인 · 결제 금지'};
  }).then(respond,e=>respond({note:'중지 · '+e.message}));return true;
 }
 if(msg.moneyReview===true&&sender.id===chrome.runtime.id&&!sender.tab&&sender.url===chrome.runtime.getURL('popup.html')){
  serial(async()=>{
   const pages=await chrome.tabs.query({url:site+'/dispatch/*'});
   if(pages.length!==1||![site+'/dispatch/?profile='+msg.profile+'#recover',site+'/dispatch/#business',site+'/dispatch/'].includes(pages[0].url))throw Error();
   const center=pages[0].id;
   const open=await chrome.tabs.query({url:'https://checkout.coupang.com/*'});
   const result=await reviewOpen(center,msg,open);
   await inject(center,displayReview,result.note);
   return result;
  }).then(respond,()=>respond({note:'진행 상태 확인 필요'}));return true;
 }
 if(msg.resumeExisting&&sender.id===chrome.runtime.id&&sender.frameId===0&&sender.tab&&sender.origin===site&&new URL(sender.url).pathname==='/dispatch/'){
  const center=sender.tab.id;
  serial(()=>recoverAutoCheckout(center)).then(respond,()=>respond({note:'기존 주문서 복구 중단 · 결제 금지'}));
  return true;
 }
 if(msg.previewResume&&sender.tab&&sender.id===chrome.runtime.id&&sender.frameId===0&&sender.origin===site&&new URL(sender.url).pathname==='/dispatch/'){
  const received=Date.now();
  let stage='프로필 조회';
  serial(async()=>{
   const center=sender.tab.id;
   const api=(action,b={})=>inject(center,request,action,b);
   const view=await api('view'),p=view.profile,j=view.job;
   stage='샵·쿠페이머니 계정';
   if(!view.shopRunner||p?.mall!=='CPKR'||j?.state!=='CHECKING'||j.vendor_no||
    view.payment?.preferred!=='MONEY'||String(view.payment.money_profile)!==String(p.id))throw Error();
   stage='예약 조회';
   const {preview}=await api('poll',{profile:p.id,login:p.login,previewOnly:true,nextWhileManual:msg.previewResume.autoNext===true});
   stage='예약 일치 여부';
   const automatic=preview?.autoNext===true;
   if(automatic!==(msg.previewResume.autoNext===true)||automatic&&(view.automation||msg.repeatEdit||msg.applyAddress))throw Error();
   if(!preview||!['order','amount','revision','current'].every(k=>preview[k]===msg.previewResume[k])||String(j.id)!==preview.current)throw Error();
   const show=note=>inject(center,displayReview,preview.order+' · '+note);
   const key='preview-resume:'+p.id+':'+preview.order+':'+preview.revision;
   const marker=(await chrome.storage.local.get(key))[key];
   const tabs=await previewCheckouts();
   if(tabs.length&&!marker){await show('다른 주문서가 열려 있어 재시도 대기 중');return {wait:true};}
   if(automatic&&marker){await show('기존 준비 이력 확인 필요 · 중복 진행 차단');return {};}
   const retry=['applied','checkout'].includes(marker)&&!tabs.length;
   if(retry&&!msg.repeatEdit){await show('배송지 수정 시험 재시작 가능 · 결제 금지');return {canRepeat:true};}
   if(msg.repeatEdit&&!retry)throw Error();
   const applyAddress=msg.applyAddress===true;
   if(applyAddress&&(!['ready','checkout'].includes(marker)||tabs.length!==1))throw Error();
   if(marker==='ready'&&!applyAddress&&tabs.length===1){
    await show('시험 입력 이력 있음 · 배송지 저장 및 선택 미확인');return {canApply:true};
   }
   if(marker&&!retry&&(!applyAddress&&marker!=='checkout'||tabs.length!==1)){await show('기존 준비 이력 확인 필요 · 재실행 차단');return {};}
   const args={...preview,profile:p.id,login:p.login,reserved:!automatic};
   stage='상품·배송지 확인';
   const v=await api('prepareNext',args);
   const target={job:{order_no:preview.order,id:'preview-'+v.work},items:[v.item],delivery:v.delivery,saleAmount:preview.amount,preview:true,moneyReview:true,applyAddress:automatic||applyAddress||retry,editExisting:automatic||retry,autoNext:automatic};
   await show('구매 내역 대조 중');
   const result=marker&&!retry?await resumePreview(center,p,j,api,args,v,target,tabs[0],view.shop):
    await previewPair(center,p,j,[view,target],api,args,v,key,received);
   if(result.ready)await chrome.storage.local.set({[key]:result.applied?'applied':'ready'});
   await show(result.note);return result;
  }).then(respond,async err=>{await inject(sender.tab.id,displayReview,'예약 주문 · '+stage+' 실패 · '+(err?.refusal?.status||'결제 금지')).catch(()=>{});respond({});});
  return true;
 }
 if(msg.recover&&sender.tab&&sender.frameId===0&&sender.origin===site&&sender.url.startsWith(site+'/dispatch/?profile=')&&sender.url.endsWith('#recover')){
  serial(()=>restart(sender.tab.id,new URL(sender.url).searchParams.get('profile'))).then(respond,e=>respond({note:recoveryError(e)}));
  return true;
 }
 if(!sender.tab||sender.frameId!==0||sender.origin!==site||new URL(sender.url).pathname!=='/dispatch/'||!/^\d+$/.test(msg.job))return false;
 serial(()=>handle(sender.tab.id,msg.job)).then(()=>respond({finished:true}),()=>respond({finished:false}));
 return true;
});
async function inject(tabId,func,...args){
 const [r]=await chrome.scripting.executeScript({target:{tabId},func,args});
 if(r?.result?.refused===true)throw Object.assign(Error('발주 사전 확인 거부'),{refusal:r.result});
 if(!r?.result)throw Error('공급처 탭이나 발주센터 연결을 확인하세요.');
 return r.result;
}
async function request(action,body){
 if(action==='view'||action==='prepareNext')body={...body,entryForRunner:true};
 if(typeof location!=='undefined'&&location.origin!=='https://biz.glomart.kr')return null;
 const r=await fetch('/api/dispatch/'+action,{method:'POST',headers:{'Content-Type':'application/json'},cache:'no-store',redirect:'error',body:JSON.stringify(body)});
 if(!r.ok&&['paymentPrompt','receiptBinding'].includes(action))return {status:r.status};
 if(!r.ok&&action==='shipmentNext')return {status:r.status};
 if(!r.ok&&(action==='preflight'||action==='prepareNext')){
  const {error}=await r.json().catch(()=>({}));
  return {refused:true,status:r.status,note:r.status===409?String(error||'').slice(0,110):''};
 }
 return r.ok?await r.json():null;
}
async function detailPrice(id,spec,product){
 const raw=await inject(id,readCoupangOffers);
 const base=offerRules.parse(raw);
 if(!base||base.group!==spec.product||base.item!==spec.id||base.vendor!==spec.vendor)throw Error();
 let row=base;
 if(product){
  const target=offerRules.orderedPack(raw,product);
  if(!target||Number(product.quantity)!==spec.quantity)throw Error();
  if(target.units!==base.units){
   if((await chrome.tabs.get(id)).active)throw Error();
   await inject(id,selectPack,base.group,base.item,base.vendor,target.units,target.price);
   row=null;
   for(let i=0;i<30;i++){
    await delay(500);
    const tab=await chrome.tabs.get(id);
    if(tab.active)throw Error();
    if(tab.status!=='complete')continue;
    const next=offerRules.parse(await inject(id,readCoupangOffers).catch(()=>null));
    if(!next||next.units!==target.units){
     // Coupang may change the route and heading but leave document.title stale.
     if(i===6&&tab.url){
      const u=new URL(tab.url);
      const changed=k=>/^\d+$/.test(u.searchParams.get(k))&&u.searchParams.getAll(k).length===1;
      if(u.origin==='https://www.coupang.com'&&u.pathname==='/vp/products/'+base.group&&
         changed('itemId')&&changed('vendorItemId')&&u.searchParams.get('itemId')!==base.item&&
         u.searchParams.get('vendorItemId')!==base.vendor)await chrome.tabs.reload(id);
     }
     continue;
    }
    if(next.group!==base.group||next.item===base.item||next.vendor===base.vendor||
      next.name!==base.name||next.unit!==base.unit||next.price!==target.price||
      JSON.stringify(next.attributes)!==JSON.stringify(base.attributes))throw Error();
    row=next;break;
   }
   if(!row)throw Error();
  }
 }
 const cost=row.price*spec.quantity;
 if(!Number.isSafeInteger(cost)||cost<=0)throw Error();
 // sku identifies the stored order line. observedSku identifies the option actually priced.
 return {cost,detail:{sku:[spec.product,spec.id,spec.vendor].join('_'),observedSku:[row.group,row.item,row.vendor].join('_'),units:row.units,quantity:spec.quantity,unitPrice:row.price}};
}

// Single assigned, weight-specific order. No transition to payment, save or submit.
function weightEvidence(spec,product){
 const url=new URL(location.href);
 const visible=e=>e.getClientRects().length&&getComputedStyle(e).visibility!=='hidden';
 const tidy=s=>String(s||'').replace(/\s+/g,'').toLowerCase();
 const opt=tidy(product.option).match(/^(\d+(?:\.\d+)?(?:kg|g))[×x*]1개$/);
 const name=tidy(product.name).replace(/,1개,\d+(?:\.\d+)?(?:kg|g)$/,'');
 if(!opt||!name||spec.quantity!==1||url.origin!=='https://www.coupang.com'||url.pathname!=='/vp/products/'+spec.product||
    url.searchParams.getAll('itemId').join(',')!==spec.id||url.searchParams.getAll('vendorItemId').join(',')!==spec.vendor)return {};
 const titles=[...document.querySelectorAll('h1,h2,[role=heading]')].filter(visible).map(e=>tidy(e.innerText));
 const expected=[name+',1개,'+opt[1],name+','+opt[1]+',1개',name+','+opt[1]+'×1개'];
 const actual=titles.filter(t=>expected.includes(t));
 if(actual.length!==1||!expected.some(title=>tidy(document.title)===title||tidy(document.title).startsWith(title+'-')||tidy(document.title).startsWith(title+'|')))return {reason:'선택 중량과 상세 상품명 불일치'};
 const ids=[...document.querySelectorAll('li')].filter(visible).map(e=>tidy(e.innerText)).filter(t=>t.startsWith('쿠팡상품번호:'));
 if(ids.length!==1||ids[0]!=='쿠팡상품번호:'+spec.product+'-'+spec.id)return {reason:'선택 상품번호 확인 필요'};
 const text=document.body.innerText;
 const head=[...document.querySelectorAll('h1,h2,[role=heading]')].find(e=>visible(e)&&tidy(e.innerText)===actual[0]);
 const section=text.split(head.innerText)[1]||'';
 const compact=tidy(section).replace(/\uFFFC/g,'');
 const pack=compact.split('중량×수량배송비포함');
 if(pack.length>1){
  const sections=pack[0].split('일반할인가');
  if(sections.length>2||/품절|판매중단/.test(pack[0]))return {reason:'판매 상태 확인 필요'};
  const before=sections.at(-1), label=opt[1]+'×1개';
  const choices=pack[1].split(/장바구니담기|바로구매/)[0];
  const rows=Array.from(choices.matchAll(/(\d+(?:\.\d+)?(?:kg|g)×\d+개)([\d,]+)원/g)).filter(x=>x[1]===label);
  const money=s=>/^(?:[1-9]\d*|[1-9]\d{0,2}(?:,\d{3})+)$/.test(s)?Number(s.replaceAll(',','')):0;
  const sale=before.replace(/(\d+%)(?=[\d,]+원)/g,'$1 ').match(/([\d,]+)원\((?:\d+(?:\.\d+)?(?:kg|g)당)[\d,]+원\)/g);
  const delivery=before.match(/배송비([\d,]+)원$/);
  if(pack.length!==2||rows.length!==1||sale?.length!==1||!delivery||
    /품절|판매중단|웰컴백|첫구매|1회적용|회원전용|원터치|쿠폰/.test(before+choices.slice(rows[0].index+rows[0][0].length).split(/\d+(?:\.\d+)?(?:kg|g)×\d+개/)[0]))
   return {reason:'선택 중량 가격·배송비 확인 필요'};
  const unit=money(sale[0].split('원')[0]),fee=money(delivery[1]),cost=money(rows[0][2]);
  if(!unit||!fee||!Number.isSafeInteger(cost)||unit+fee!==cost)return {reason:'배송비 포함 금액 불일치'};
  return {cost};
 }
 const top=section.split(/총 수량|개당 중량|배송비 포함|다른 판매자|도착 보장|장바구니 담기/)[0]?.slice(0,420);
 if(!top||/일시품절|판매중단|웰컴백|첫 구매|1회 적용|회원 전용|원터치/.test(top))return {reason:'가격 또는 판매 조건 확인 필요'};
 const amounts=[...top.replace(/\([^()]*당[^()]*\)/g,'').matchAll(/(?<![\d,])([\d,]+)원/g)].map(m=>Number(m[1].replaceAll(',','')));
 if(amounts.length!==1||!Number.isSafeInteger(amounts[0])||amounts[0]<=0)return {reason:'단일 판매가 확인 필요'};
 return {cost:amounts[0]};
}
function sameWeightLine(a,b){
 return !!a&&!!b&&['mall','name','option','quantity'].every(k=>a[k]===b[k]);
}
function weightSpec(item,line){
 // The search landing may describe the default pack. Only follow an exact supplier SKU link.
 const url=new URL(item.product_url);
 const context=['rank','searchId','q','searchRank','sourceType'].some(k=>url.searchParams.get(k));
 return productSpec('CPKR',{...item,option_value:line.option,entry_only:context});
}
async function addressOnly({order,amount,profile:p,center,line,resumeJob,fromProduct=false,moneyReview=false}){
 const show=note=>inject(center,displayWatch,order+' · '+note);
 const api=(action,b={})=>inject(center,request,action,b);
 let step='배정 상태 확인';
 try{
  if(!/^\d{8}-A\d{7}$/.test(order)||!Number.isSafeInteger(amount)||amount<=0||p.mall!=='CPKR'||Number(line.quantity)!==1)throw Error();
  const ctx={profile:p.id,mall:p.mall,order,login:p.login};
  const view=async()=>{
   const pages=await chrome.tabs.query({url:site+'/dispatch/*'});
   if(pages.length!==1||pages[0].id!==center||!await remembered(p))throw Error();
   const data=await api('view',ctx);
   if(profileKey(data.profile)!==profileKey(p))throw Error();
   return data;
  };
  const initial=await view();
  if(resumeJob!==undefined){
   step='기존 작업 번호 확인';
   if(!initial.job||!/^\d+$/.test(resumeJob)||String(initial.job.id)!==resumeJob)throw Error();
  }
  if(initial.job&&!fromProduct){
   step='기존 주문 배정·상품·배송지 확인';
   const saved=initial.items?.[0],job=initial.job,key='prepared-'+job.id;
   if(job.state!=='CHECKING'||job.order_no!==order||!initial.delivery||initial.items?.length!==1||initial.automation?.held||
     saved.product_name!==line.name||saved.option_value!==line.option||Number(saved.quantity)!==1)throw Error();
   // Only an explicit resume can adopt an existing checkout without an opening marker.
   const phase=(await chrome.storage.local.get(key))[key];
   step=phase==='review'?'이미 입력한 배송지 검토':phase==='hold'?'보류된 주문 확인':'기존 진행 기록 확인';
   if(!['checkout','opening'].includes(phase)&&!(resumeJob && (phase===undefined||phase==='login'||phase==='review')))throw Error();
   step='단일 주문서 탭 확인';
   const existing=await chrome.tabs.query({url:'https://checkout.coupang.com/direct/checkout/*'});
   if(existing.length){
    if(existing.length!==1||existing[0].active)throw Error();
    const tab=existing[0];
    if(!tab.url||tab.pendingUrl||tab.discarded||!/^([0-9]+_){2}[0-9]+$/.test(saved.pi_ii_vi))throw Error();
    const verify=async()=>{
     const tabs=await chrome.tabs.query({url:'https://checkout.coupang.com/direct/checkout/*'});
     const marker=(await chrome.storage.local.get(key))[key];
     if(tabs.length!==1||tabs[0].id!==tab.id||tabs[0].url!==tab.url||tabs[0].active||tabs[0].pendingUrl||
        (marker!==phase&&(phase==='review'||marker!=='checkout')))throw Error();
     const now=await view();
     const list=(await api('orders',{query:order,filter:'ACTIVE'})).orders.filter(x=>x.order_no===order&&x.mall_code===p.mall);
     if(now.job?.id!==job.id||now.job.state!=='CHECKING'||now.automation?.held||!now.delivery||
       JSON.stringify([now.items,now.delivery])!==JSON.stringify([initial.items,initial.delivery])||
       list.length!==1||Number(list[0].total_payment_price)!==amount||list[0].products.length!==1||
       !sameWeightLine(list[0].products[0],line))throw Error();
    };
    return await finishDirect(center,existing[0].id,p,initial,amount,verify,phase==='review');
   }
   throw Error();
  }
  const prior=initial.job,mark='prepared-'+prior?.id;
  const noCheckout=async()=>!(await chrome.tabs.query({url:'https://checkout.coupang.com/*'})).length;
  if(fromProduct){
   step='이전 작업 및 주문서 종료 확인';
   if(!resumeJob||prior?.state!=='CHECKING'||prior.order_no!==order||initial.automation?.held||
      initial.items?.length!==1||!initial.delivery||(await chrome.storage.local.get(mark))[mark]!=='review'||!await noCheckout())throw Error();
   const saved=initial.items[0];
   if(saved.product_name!==line.name||saved.option_value!==line.option||Number(saved.quantity)!==1)throw Error();
  }else if(initial.job||initial.queue.length!==1||initial.queue[0].order_no!==order)throw Error();
  const req={...ctx,amount,confirmed:true};
  step='주문 금액·원본 링크 사전 조회';
  const {item,revision}=fromProduct?{item:initial.items[0]}:await api('preflight',req);
  step='주문 상품·링크 대조';
  const spec=fromProduct&&!item.product_url?productSpec('CPKR',item):weightSpec(item,line);
  if(spec.quantity!==1||(!fromProduct&&!item.product_url)||[spec.product,spec.id,spec.vendor].join('_')!==item.pi_ii_vi)throw Error();
  const checkLine=async()=>{
   const rows=(await api('orders',{query:order,filter:fromProduct?'ACTIVE':'PENDING'})).orders.filter(o=>o.order_no===order&&o.mall_code===p.mall);
   if(rows.length!==1||Number(rows[0].total_payment_price)!==amount||rows[0].products.length!==1||!sameWeightLine(rows[0].products[0],line))throw Error();
  };
  step='배정 목록 상품 대조';await checkLine();
  step='쿠팡 계정 확인';await show(step);
  const {id}=await orderTab(p,spec.url);
  await loaded(id);
  const account=async()=>{if(!await remembered(p)||await accountState(p,await inject(id,coupangSession,p.login))!=='matched')throw Error();};
  await account();
  step='상품·수량 확인';await show(step);
  let selected=await inject(id,prepare,spec);
  if(spec.entryOnly&&selected.optionUrl){
   const exact=productSpec('CPKR',{...item,entry_only:false,product_url:selected.optionUrl});
   if(exact.id!==spec.id||exact.vendor!==spec.vendor||exact.product!==spec.product)throw Error();
   await account();await checkLine();
   await chrome.tabs.update(id,{url:exact.url});await loaded(id);await account();
   selected=await inject(id,prepare,exact);
  }
  if(!selected.ok)return show('중지 · '+(selected.message||step));
  step='중량·가격 확인';
  const evidence=await inject(id,weightEvidence,spec,line);
  if(!evidence.cost)return show('중지 · '+(evidence.reason||step));
  await account();await checkLine();
  const sku=[spec.product,spec.id,spec.vendor].join('_');
  if(fromProduct){
   step='실시간 가격 및 주문 상태 재확인';
   if(evidence.cost>amount||!Number.isSafeInteger(evidence.cost)||evidence.cost<=0)throw Error();
   const fresh=async()=>{
    const now=await view();
    if(now.job?.state!=='CHECKING'||now.job.id!==prior.id||now.job.order_no!==order||now.automation?.held||
      (await chrome.storage.local.get(mark))[mark]!=='review'||JSON.stringify([now.items,now.delivery])!==JSON.stringify([initial.items,initial.delivery]))throw Error();
    await checkLine();
   };
   await fresh();await account();
   if((await inject(id,weightEvidence,spec,line)).cost!==evidence.cost||!await noCheckout())throw Error();
   step='새 주문서 이동';await show(step);
   await inject(id,checkoutStep,spec,'open',p.login,await remembered(p)).catch(()=>null);
   await loaded(id);
   const verify=async()=>{
    await fresh();
    const tabs=await chrome.tabs.query({url:'https://checkout.coupang.com/*'});
    if(tabs.length!==1||tabs[0].id!==id||tabs[0].active||tabs[0].pendingUrl||!tabs[0].url?.startsWith('https://checkout.coupang.com/direct/checkout/'))throw Error();
   };
   await verify();
   return await finishDirect(center,id,p,{...initial,moneyReview},amount,verify,true,evidence.cost);
  }
  const verdict=await api('preflight',{...req,revision,product_url:item.product_url,cost:evidence.cost,detail:{sku,quantity:1,unitPrice:evidence.cost}});
  if(verdict.over||evidence.cost>amount)return show(verdict.note);
  step='담당 작업 확보';
  await api('claim',{...ctx,work:initial.queue[0].work_id});
  const first=await view(),saved=first.items?.[0];
  if(first.job?.order_no!==order||!first.delivery||first.items?.length!==1||saved.pi_ii_vi!==item.pi_ii_vi||
   saved.product_name!==line.name||saved.option_value!==line.option||Number(saved.quantity)!==1)throw Error();
  const fresh=async()=>{
   const now=await view();
   if(now.job?.state!=='CHECKING'||now.job.id!==first.job.id||!now.delivery||
    JSON.stringify([now.items,now.delivery])!==JSON.stringify([first.items,first.delivery]))throw Error();
  };
  const key='prepared-'+first.job.id;
  await fresh();await account();
  if((await inject(id,weightEvidence,spec,line)).cost!==evidence.cost||(await chrome.storage.local.get(key))[key])throw Error();
  return await enter(id,spec,first,fresh,key);
  async function enter(id,spec,first,fresh,key){
   const checkout=async action=>inject(id,checkoutStep,spec,action,p.login,await remembered(p));
  step='주문서 이동 전 버튼 검증';await show(step);
  await chrome.storage.local.set({[key]:'opening'});
  const opened=await checkout('open').catch(()=>null);
  await loaded(id);await fresh();
  if((await chrome.tabs.get(id)).url?.startsWith('https://checkout.coupang.com/direct/checkout/'))
   return await finishDirect(center,id,p,first,amount,fresh);
  if(!opened?.ok)throw Error();
  await chrome.storage.local.set({[key]:'checkout'});
  step='주문서 상품·배송비 포함 총액 확인';
  const {cost}=await checkout('quote');
  if(!cost||cost>amount)throw Error();
  if(await deliverySlot(p)){step='전용 배송지 수정 미지원 주문서';throw Error();}
  step='새 배송지 양식 확인';
  if(!(await checkout('address')).ok)throw Error();
  await delay(1200);await fresh();
  if(!(await checkout('form')).ok||(await checkout('quote')).cost!==cost)throw Error();
  step='새 배송지 입력 및 검증';
  const done=await inject(id,prepare,{delivery:first.delivery,mall:p.mall});
  if(!done.ok)throw Error();
  await fresh();
  if((await checkout('quote')).cost!==cost)throw Error();
  await chrome.storage.local.set({[key]:'review'});
  await bindPaidTab(center,id,p,first.job,cost);
  return show(line.option+' · '+cost.toLocaleString('ko-KR')+'원 · 배송지 입력 완료 · 저장 및 결제 안 함');
  }
 }catch(error){
  const refusal=error?.refusal;
  const why=refusal?step+' ('+refusal.status+') '+refusal.note:step+' 필요';
  return show('중지 · '+why+' · 자동 재시도 안 함');
 }
}
async function priceOnly({order,amount,profile:p}){
 const centers=await chrome.tabs.query({url:site+'/dispatch/*'});
 if(centers.length!==1||!await remembered(p))throw Error();
 const call=extra=>inject(centers[0].id,request,'preflight',{order,amount,profile:p.id,login:p.login,confirmed:true,...extra});
 const {item,revision}=await call({});
 const list=await inject(centers[0].id,request,'orders',{filter:'PENDING',query:order});
 const matches=list.orders.filter(o=>o.order_no===order&&o.mall_code==='CPKR'&&Number(o.total_payment_price)===amount);
 if(matches.length!==1||matches[0].products?.length!==1)throw Error();
 const product=matches[0].products[0];
 const spec=productSpec('CPKR',item);
 const {id}=await orderTab(p,spec.url);
 await loaded(id);
 if(!await remembered(p)||await accountState(p,await inject(id,coupangSession,p.login))!=='matched')return '쿠팡 계정 확인 필요 · 발주 중지';
 const quote=await detailPrice(id,spec,product);
 if(!await remembered(p)||await accountState(p,await inject(id,coupangSession,p.login))!=='matched')throw Error();
 const result=await call({...quote,revision,product_url:item.product_url});
 return order+' · '+quote.detail.units+'개 · 발주가 '+quote.cost.toLocaleString('ko-KR')+'원 · '+result.note;
}
// Register first, then check the current tab to cover a completion during listener setup.
// Never accept the old document while the new URL is pending.
async function waitForDispatchPage(id,accept,timeout){
 const updates=chrome.tabs.onUpdated;
 return new Promise((resolve,reject)=>{
  let done=false;
  const finish=error=>{
   if(done)return;
   done=true;
   clearTimeout(timer);
   updates.removeListener(onChange);
   if(error)reject(error);else resolve();
  };
  const inspect=t=>{
   if(done)return;
   try{
    if(t.discarded||t.pinned)throw Error('작업 탭 변경');
    if(!t.pendingUrl&&t.status==='complete'&&accept(t))finish();
   }catch(e){finish(e);}
  };
  const onChange=(tabId,change,t)=>{if(tabId===id)inspect(t);};
  const timer=setTimeout(()=>finish(Error('공급처 페이지 지연')),timeout);
  updates.addListener(onChange);
  chrome.tabs.get(id).then(inspect,finish);
 });
}
async function loaded(id){
 await delay(600);
 for(let i=0;i<35;i++){
  const t=await chrome.tabs.get(id);
  if(t.status==='complete'&&t.url?.startsWith('https://'))return;
  await delay(400);
 }
 throw Error('공급처 페이지 지연');
}
function displayFollowing(note){
 const box=document.getElementById('gm-following')||document.createElement('p');
 box.id='gm-following';box.textContent=note;document.body.prepend(box);return true;
}
function weightQuote(spec,line){
 const u=new URL(location.href),clean=s=>String(s||'').replace(/\s+/g,'').toLowerCase();
 if(u.origin!=='https://www.coupang.com'||u.pathname!=='/vp/products/'+spec.product||u.searchParams.getAll('itemId').join(',')!==spec.id||u.searchParams.getAll('vendorItemId').join(',')!==spec.vendor)return {};
 const visible=e=>e.getClientRects().length&&getComputedStyle(e).visibility!=='hidden';
 const titles=[...document.querySelectorAll('h1,h2,[role=heading]')].filter(e=>visible(e)&&clean(e.innerText).startsWith(clean(line.name))&&clean(e.innerText).includes(clean(line.option).replace('×',',')));
 if(!titles.length&&clean(line.name)&&clean(line.option)){
  // A separate option row and membership offer do not prove a payable total. Stop only.
  const norm=v=>clean(v).replace(/[\u200b-\u200f\ufffc]/g,'').replace(/[x*]/g,'×');
  const body=norm(document.body.innerText),pos=body.indexOf(norm(line.name));
  const section=pos<0?'':body.slice(pos,pos+1500).split('장바구니담기')[0];
  const price=section.match(/와우가입.{0,160}?일반판매가[^\d]{0,10}([1-9]\d{0,2}(?:,\d{3})+)원/);
  const inputs=[...document.querySelectorAll('input[name="quantity"],input.prod-quantity__input,input[class*="quantity"],[class*="quantity"] input,[class*="number-picker"] input')].filter(visible);
  // Separate pack label: only the ordinary price immediately before the unit price.
  if(/^\d+g×[1-9]\d*개$/.test(norm(line.option))&&spec.quantity===1){
   const headings=[...document.querySelectorAll('h1,h2,[role=heading]')].filter(e=>visible(e)&&norm(e.innerText)===norm(line.name));
   const offers=section.split('일반판매가');
   const match=offers.length===2&&offers[1].match(/^(?:\d{1,3}%[1-9]\d{0,2}(?:,\d{3})+원)?([1-9]\d{0,2}(?:,\d{3})+)원\(100g당[\d,]+원\)무료배송/);
   const choices=section.split('개당중량×수량:');
   const selected=choices.length===2&&choices[1].startsWith(norm(line.option))&&/^(?:1)?수량빼기/.test(choices[1].slice(norm(line.option).length));
   if(match&&selected&&headings.length===1&&inputs.length===1&&Number(inputs[0].value)===1&&!inputs[0].disabled&&!/품절|판매중단|원터치|배송비|유료배송/.test(section))
    return {cost:Number(match[1].replaceAll(',',''))};
   return {reason:'팩 구성·일반판매가 확인 필요 '+[!!match,selected,headings.length===1,inputs.length===1].map(Number).join('')};
  }
  const suffix=section.split('중량×수량:'+norm(line.option))[1];
  const checks=[inputs.filter(e=>!e.disabled).length===1&&Number(inputs.find(e=>!e.disabled).value)===spec.quantity,
   [...document.querySelectorAll('h1,h2,[role=heading]')].filter(e=>visible(e)&&norm(e.innerText)===norm(line.name)).length===1,
   /^(?:적립|수량빼기|수량더하기|$)/.test(suffix??'-'),section.includes('무료배송')&&!/품절|판매중단/.test(section)];
  const exact=checks.every(Boolean);
  if(price&&section.includes(norm(line.option)))
   return {exact,checks:checks.map(Number).join(''),regular:Number(price[1].replaceAll(',','')),reason:'가입 쿠폰 제외 · 일반판매가 합계 확인 필요'};
 }
 if(titles.length!==1)return {reason:'상품명·규격 불일치'};
 const text=clean(document.body.innerText.split(titles[0].innerText)[1]).replace(/\uFFFC/g,'').split('일반할인가').at(-1);
 const top=text.split(/배송비포함|총수량|도착예정|판매자:|개당중량|장바구니담기/)[0].slice(0,450);
 if(/품절|판매중단|첫구매|웰컴백|원터치|와우가입|쿠폰/.test(top))return {reason:'판매 조건 확인 필요'};
 const m=[...top.matchAll(/([1-9]\d{0,2}(?:,\d{3})+|[1-9]\d*)원\([^()]*당[\d,]+원\)/g)];
 if(m.length!==1)return {reason:'일반 판매가 확인 필요'};
 const price=Number(m[0][1].replaceAll(',',''));
 if(!Number.isSafeInteger(price)||price<1)return {};
 return {cost:price*spec.quantity};
}
const previewCheckouts=()=>chrome.tabs.query({url:['https://checkout.coupang.com/*','https://order.coupang.com/checkout/*']});
async function linkBoundOrder({fresh,id,result,cost,job,p,expense,registered,url,j,order,reservation,amount,api,center,mark}){
    await fresh();
    mark('최종배정');
    if((await inject(id,directPage,result.spec,'verify')).cost!==cost)throw Error('결제 연결 실패 · 결제금액');
    if(!(await inject(id,verifyDelivery,job.delivery)).ok)throw Error('결제 연결 실패 · 배송지');
    if(!await remembered(p)||dispatchSnapshot(await expense())!==dispatchSnapshot(registered))throw Error('결제 연결 실패 · 증빙사업자');
    const checkout=checkoutNumber(new URL(url));
    if(!checkout)throw Error('결제 연결 실패');
    const body={secondary:true,current:String(j.id),order,profile:p.id,login:p.login,checkout,cost:cost,
     work:reservation.work,revision:reservation.revision,amount,sku:job.items[0].pi_ii_vi};
    const probe=await inject(id,armBoundCheckout,order,url,cost,true);
    if(!probe.ok)throw Error('결제 연결 실패 · '+probe.reason);
    mark('주문서검증');
    if(!(await api('bindCheckout',body)).linked)throw Error('결제 연결 실패');
    mark('서버연결');
    await chrome.storage.session.set({['receipt:'+id]:{body,center,expires:Date.now()+7200000}});
    const armed=await inject(id,armBoundCheckout,order,url,cost);
    if(!armed.ok)throw Error('결제 연결 실패');
    mark('결제준비');
    await inject(center,displayFollowing,order+' · 배송지·문 앞·출입 및 지출증빙 확인 · 쿠페이머니 '+cost+'원 · 결제 전');
}
// A restarted worker may finish one existing checkout, never create another.
async function recoverAutoCheckout(center){
 const tabs=await previewCheckouts();
 if(tabs.length!==1||!tabs[0].url?.startsWith('https://checkout.coupang.com/direct/checkout/'))return {};
 const tab=tabs[0],started=Date.now(),times=[];
 const mark=label=>times.push(label+' '+(Date.now()-started)+'ms');
 const api=(action,b={})=>inject(center,request,action,b);
 const view=await api('view'),p=view.profile,j=view.job;
 if(!view.shopRunner||p?.mall!=='CPKR'||j?.state!=='CHECKING'||j.vendor_no||j.cost||view.automation||
    view.payment?.preferred!=='MONEY'||String(view.payment.money_profile)!==String(p.id))return {};
 const prefix='preview-resume:'+p.id+':';
 const keys=(await chrome.storage.local.getKeys()).filter(k=>k.startsWith(prefix));
 const flags=await chrome.storage.local.get(keys);
 const pending=keys.filter(k=>flags[k]==='checkout');
 if(!pending.length)return {};
 const {orders}=await api('orders',{filter:'PENDING'});
 const matches=[];
 for(const o of orders){
  const item=o.products?.[0];
  if(o.mall_code!=='CPKR'||o.products.length!==1||o.mall_order_no||o.operator_id!==view.id||o.assigned_shop!==view.shop)continue;
  const vendor=item.pi_ii_vi?.split('_').pop();
  if(new URL(tab.url).searchParams.getAll('item[]').join(',')!==vendor+':1')continue;
  const start=prefix+o.order_no+':';
  for(const key of pending)if(key.startsWith(start))matches.push({key,order:o.order_no,revision:key.slice(start.length),amount:Number(o.total_payment_price)});
 }
 if(matches.length!==1)return {note:'기존 주문서와 일치하는 단일 예약 없음 · 결제 금지'};
 const {key,order,revision,amount}=matches[0];
 const args={order,revision,amount,current:String(j.id),profile:p.id,login:p.login,reserved:true,autoNext:true};
 const v=await api('prepareNext',args);
 const target={job:{order_no:order,id:'preview-'+v.work},items:[v.item],delivery:v.delivery,saleAmount:amount,preview:true,moneyReview:true,applyAddress:true,editExisting:true,autoNext:true};
 mark('예약확인');
 await inject(center,displayReview,order+' · 기존 주문서 중복 대조 중');
 const result=await resumePreview(center,p,j,api,args,v,target,tab,view.shop,mark);
 mark('종료');
 if(result.ready&&result.applied)await chrome.storage.local.set({[key]:'applied'});
 await inject(center,displayDispatchTiming,order+' · 복구 UTC '+new Date(started).toISOString()+' · 누적 '+times.join(' · '));
 return {note:order+' · '+result.note};
}
async function resumePreview(center,p,j,api,args,v,target,tab,shop,timing=()=>{}){
 let step='기존 시험 주문서';
 try{
  const {id,url}=tab,order=args.order,amount=args.amount;
  const item=v.item,spec=productSpec('CPKR',item);
  if(!url?.startsWith('https://checkout.coupang.com/direct/checkout/')||tab.pendingUrl||tab.pinned||tab.discarded||spec.quantity!==1)throw Error();
  const mark=await inject(id,no=>({same:[...document.querySelectorAll('[role=status]')].some(n=>n.innerText===no+' · 시험 주문서 · 결제 금지')}),order);
  if(target.autoNext){
   if(tab.active||tab.status!=='complete'||!checkoutNumber(new URL(url))||
    (await chrome.storage.session.get('receipt:'+id))['receipt:'+id])throw Error();
   if(mark.same){
    // Restore the identical unsubmitted trial URL only. Never resubmit a form.
    const verified=await inject(id,directPage,{amount,vendor:spec.vendor,quantity:1,name:item.product_name,option:item.option_value},'verify');
    if(!verified.cost||verified.cost*10000>amount*(10000-v.margin))throw Error();
    const safe=await inject(id,()=>({ok:!globalThis.glomartOrderCheck&&!!document.querySelector('#gm-trial-protection')&&
     !/주문이 완료|결제 진행 중|결제가 완료/.test(document.body.innerText)}));
    if(!safe.ok)throw Error();
    await chrome.tabs.update(id,{url});
    await loaded(id);
    const current=await chrome.tabs.get(id);
    if(current.url!==url||current.pendingUrl||current.active)throw Error();
   }
   const clean=await inject(id,()=>({ok:!globalThis.glomartOrderCheck&&!document.querySelector('#gm-trial-protection')&&
    !/주문이 완료|결제 진행 중|결제가 완료/.test(document.body.innerText)}));
   if(!clean.ok)throw Error();
  }else if(!mark.same)throw Error();
  const quote=await inject(id,directPage,{amount,vendor:spec.vendor,quantity:1,name:item.product_name,option:item.option_value},'verify');
  if(!quote.cost||quote.cost*10000>amount*(10000-v.margin))throw Error();
  timing('주문서대조');step='구매 계정 및 중복';
  const {vendors}=await api('cardJobs');
  const vendor=vendors?.find(n=>/^[1-9]\d{8,24}$/.test(n));
  if(!vendor)throw Error();
  const history='https://mc.coupang.com/ssr/desktop/order/list';
  const detail=history.slice(0,-4)+vendor;
  const audit=await chrome.tabs.create({url:history,active:false});
  try{
   if(!await absentFromOrders(p,spec.vendor,item.product_name,item.option_value,audit))throw Error();
   const page=await chrome.tabs.get(audit.id);
   if(page.active||page.url!==history)throw Error();
   await chrome.tabs.update(audit.id,{url:detail});await loaded(audit.id);
   let match=false;
   for(let n=0;n<12&&!match;n++){match=(await inject(audit.id,historyMatch,vendor)).matched;if(!match)await delay(300);}
   if(!match)throw Error();
   await accountState(p,'matched');
  }finally{
   const page=await chrome.tabs.get(audit.id).catch(()=>null);
   if(page&&!page.active&&[detail,history].includes(page.url))await chrome.tabs.remove(audit.id);
  }
  timing('구매이력·계정');step='현재 배정 및 증빙';
  const expense=async()=> (await api('expenseNumber',{shop,profile:p.id,job:j.id,order:j.order_no})).certificate;
  const registered=await expense();
  if(!businessId(registered?.registration))throw Error();
  const fresh=async()=>{
   const open=await previewCheckouts();
   if(open.length!==1||open[0].id!==id||open[0].url!==url||open[0].pendingUrl||open[0].pinned||open[0].discarded)throw Error();
   const pair=await api('prepareNext',{...args,withCurrent:true});
   if(dispatchSnapshot(dispatchReservation(pair))!==dispatchSnapshot(v)||dispatchSnapshot(await expense())!==dispatchSnapshot(registered))throw Error();
   const now=pair.current||await api('view');
   if(!now.shopRunner||now.shop!==shop||profileKey(now.profile)!==profileKey(p)||now.job?.id!==j.id||now.job.state!=='CHECKING'||
    now.payment?.preferred!=='MONEY'||String(now.payment.money_profile)!==String(p.id))throw Error();
  };
  await fresh();
  await chrome.tabs.update(id,{active:true});await delay(600);
  step='주문서 배송 및 증빙';
  const result=await finishDirect(center,id,p,{...target,shop,pairPreview:true,registered},amount,fresh,true,quote.cost,undefined,timing);
  if(target.autoNext){
   if(!result?.ready||!result.applied)throw Error();
   step='결제 연결';
   await linkBoundOrder({fresh,id,result,cost:quote.cost,job:target,p,expense,registered,url,j,order,reservation:v,amount,api,center,mark:timing});
   return {ready:true,applied:true,note:'기존 주문서 대조 완료 · 결제 전'};
  }
  return result?.ready?{ready:true,applied:!!result.applied,note:result.applied?'주문서 배송지 적용 대조 완료 · 결제 금지':'시험 입력만 완료 · 배송지 저장 및 선택 안 함'}:{note:'주문서 입력 중단 · 결제 안 함'};
 }catch(e){return {note:step+' 확인 필요 · '+(e.message?.startsWith('결제 연결 실패')?e.message+' · ':'')+'결제 금지'};}
}
async function absentFromOrders(p,vendor,name,option,audit){
 if(!/^\d+$/.test(vendor))return false;
 const url='https://mc.coupang.com/ssr/desktop/order/list';
 const {id}=audit||await orderTab(p,url);
 try{
  if(chrome.tabs.onUpdated)await waitForDispatchPage(id,t=>t.url===url,14600);
  else await loaded(id);
  const check=async()=>inject(id,(vendor,name,option)=>{
   if(location.href!=='https://mc.coupang.com/ssr/desktop/order/list'||!document.body.innerText.includes('주문 상세보기'))return {ok:false};
   const clean=v=>v.replace(/\s+/g,'').toLowerCase();
   const rows=[...document.querySelectorAll('table')].filter(t=>t.getClientRects().length&&t.querySelector('a[href*="vendorItemId="]'));
   const base=clean(name).split(',')[0],weight=clean(option).split('×')[0];
   if(!rows.length||!base||!weight)return {ok:false};
   return {ok:rows.every(t=>{
    const text=clean(t.innerText);
    return ![...t.querySelectorAll('a[href]')].some(a=>new URL(a.href).searchParams.get('vendorItemId')===vendor)&&!(text.includes(base)&&text.includes(weight));
   })};
  },vendor,name,option);
  for(let n=0;n<8;n++){if((await check()).ok)return true;await delay(350);}
  return false;
 }catch{return false;}
}
// Explicit preview only. Never release a real job or navigate away from an unrelated checkout.
function historyMatch(vendor){
 if(!/^[1-9]\d{8,24}$/.test(vendor)||location.href!=='https://mc.coupang.com/ssr/desktop/order/'+vendor)return {};
 const text=document.body.innerText.replace(/\s/g,'');
 return {matched:text.includes('로그아웃')&&text.includes('총결제금액')&&text.match(/주문번호(\d+)/)?.[1]===vendor};
}
// HTTP adds ok only to the outer response. Compare like-for-like envelopes.
function dispatchReservation(pair){
 if(!pair?.reservation)return pair;
 if(pair.ok!==true)throw Error('신규 주문 배정 변경');
 return {...pair.reservation,ok:true};
}
function dispatchSnapshot(value){
 return JSON.stringify(value,(_,v)=>v&&typeof v==='object'&&!Array.isArray(v)?
  Object.fromEntries(Object.keys(v).sort().map(k=>[k,v[k]])):v);
}
async function previewPair(center,p,j,jobs,api,args,reservation,resumeKey=null,received=Date.now()){
 const times={};
 const mark=label=>{if(args.autoNext)times[label]=Date.now()-received;};
 let phase='두 주문 확인';
 try{
  phase='사업자등록번호';
  const expense=async()=> (await api('expenseNumber',{shop:jobs[0].shop,profile:p.id,job:j.id,order:j.order_no})).certificate;
  const registered=await expense();
  if(!businessId(registered?.registration))return {note:'사업자등록번호 미등록 · 결제 준비 중지'};
  const slotKey='dispatch-work:CPKR';
  const first=jobs[0];
  const stable=async()=>{
   const pair=args.autoNext===true?await api('prepareNext',{...args,withCurrent:true}):null;
   // Older servers return the plain reservation. Still require both checks.
   const now=pair?.current??await api('view');
   const next=dispatchReservation(pair)??await api('prepareNext',args);
   if(!now.shopRunner||now.job?.id!==j.id||now.job.state!=='CHECKING'||now.job.vendor_no||
    (!resumeKey&&now.automation?.held)||profileKey(now.profile)!==profileKey(p))throw Error('프로필 또는 기존 작업 변경');
   for(const k of ['delivery','items','saleAmount','payment']){
    if(dispatchSnapshot(now[k])!==dispatchSnapshot(first[k]))throw Error('기존 주문 변경 '+k);
   }
   if(dispatchSnapshot(next)!==dispatchSnapshot(reservation))throw Error('신규 주문 배정 변경');
  };
  const lines=(resumeKey?jobs.slice(1):jobs).map(job=>{
   const item=job.items[0],spec=productSpec('CPKR',item),amount=Number(job.saleAmount);
   if(!job.delivery||spec.quantity!==1||!Number.isSafeInteger(amount)||amount<=0||!item.product_name||!item.option_value||
    !/^\d+(?:\.\d+)?(?:kg|g)\s*×\s*\d+개$/i.test(item.option_value))throw Error();
   return {job,spec,amount,line:{name:item.product_name,option:item.option_value,quantity:1}};
  });
  if(resumeKey?lines.length!==1:(lines.length!==2||lines[0].spec.vendor===lines[1].spec.vendor))throw Error();
  let id,foreground=false;
  const owned=async()=>{
   const slot=(await chrome.storage.session.get(slotKey))[slotKey];
   if(!slot||slot.profile!==profileKey(p)||slot.id!==id)throw Error();
   const t=await chrome.tabs.get(id),key='receipt:'+id;
   if(t.active!==foreground||t.pendingUrl||t.discarded||t.pinned||t.status!=='complete'||(await chrome.storage.session.get(key))[key])throw Error('작업 탭 변경');
   return t;
  };
  for(const {job,spec,line} of lines){
   phase='구매 이력 전 배정 검증';
   await inject(center,displayReview,phase+' 대조 중');
   await stable();
   mark('배정검증');
   phase='구매 이력 탭 연결';
   const historyTab=await orderTab(p,'https://mc.coupang.com/ssr/desktop/order/list');
   mark('이력탭');
   phase='구매 이력 대조';
   if(!await absentFromOrders(p,spec.vendor,line.name,line.option,historyTab)){
    const t=await chrome.tabs.get(historyTab.id);
    const why=/Access Denied/i.test(t.title)?'쿠팡 구매 이력 접근 거부':t.url!=='https://mc.coupang.com/ssr/desktop/order/list'?'구매 이력 경로 또는 로그인 변경':'구매 이력 미확인 또는 동일 상품 존재';
    return {note:why+' · 중복 방지 중지'};
   }
   id??=(await chrome.storage.session.get(slotKey))[slotKey]?.id;
   await owned();
  }
  // Use only a completed order for this profile and payer, visible in the current purchase history.
  phase='구매 계정의 발주 완료 내역';mark('구매이력');
  if(!await remembered(p)){
   const {vendors}=await api('cardJobs');
   const vendor=vendors?.find(v=>/^[1-9]\d{8,24}$/.test(v));
   if(!vendor)return {note:'기존 발주 완료 주문번호 없음 · 구매 계정 확인 필요'};
   const history=(await owned()).url;
   if(history!=='https://mc.coupang.com/ssr/desktop/order/list')throw Error();
   const detail=history.slice(0,-4)+vendor;
   await chrome.tabs.update(id,{url:detail});await loaded(id);
   let matched=false;
   for(let i=0;i<12;i++){
    if((await inject(id,historyMatch,vendor)).matched){matched=true;break;}
    await delay(350);
   }
   if((await owned()).url!==detail)throw Error();
   await chrome.tabs.update(id,{url:history});await loaded(id);
   if(!matched)return {note:'이 프로필의 기존 쿠팡 발주 완료 내역 확인 필요 · 개인정보 입력 중지'};
   await stable();await owned();
   await accountState(p,'matched');
  }
  let previous;
  for(const {job,spec,amount,line} of lines){
   const order=job.job.order_no;
   phase=order+' · 상품 진입';mark('계정');
   mark(job.items[0].product_url?'저장링크':'식별번호링크');
   await stable();
   const tab=await owned();
   if(previous){
    if(tab.url!==previous.url||(await chrome.tabs.query({url:'https://checkout.coupang.com/*'})).length!==1||
     (await inject(id,directPage,previous.spec,'verify')).cost!==previous.spec.cost)throw Error();
    await owned();
    await chrome.tabs.update(id,{url:spec.url});
   }else if((await orderTab(p,spec.url)).id!==id)throw Error();
   if(job.autoNext&&chrome.tabs.onUpdated){
    const target=new URL(spec.url);
    await waitForDispatchPage(id,t=>{
     const u=new URL(t.url);
     return u.origin===target.origin&&u.pathname===target.pathname;
    },14600);
   }else await loaded(id);
   const checkAccount=async()=>{
    await owned();
    if(!['signed','matched'].includes(await accountState(p,await inject(id,coupangSession,p.login))))throw Error();
   };
   phase=order+' · 계정 및 옵션';
   await checkAccount();
   let selected=await inject(id,prepare,spec);
   if(selected.optionUrl){
    const exact=productSpec('CPKR',{pi_ii_vi:[spec.product,spec.id,spec.vendor].join('_'),product_url:selected.optionUrl});
    if(exact.id!==spec.id)throw Error();
    await owned();await chrome.tabs.update(id,{url:exact.url});await loaded(id);await checkAccount();
    selected=await inject(id,prepare,spec);
   }
   if(!selected.ok)throw Error();
   phase=order+' · 상품 가격';
   const quote=async()=>await inject(id,/kg/i.test(line.option)?weightEvidence:weightQuote,spec,line);
   const q=await quote();
   if(!Number.isSafeInteger(q.cost)||q.cost<=0||q.cost*10000>amount*(10000-reservation.margin))
    return {note:phase+' 확인 필요 · '+(q.reason||'가격 기준 초과')};
   await stable();await checkAccount();
   phase=order+' · 주문서 이동';
   if((await quote()).cost!==q.cost||(await chrome.tabs.query({url:'https://checkout.coupang.com/*'})).length)throw Error();
   if(resumeKey){
    await stable();
    const prior=(await chrome.storage.local.get(resumeKey))[resumeKey];if(job.editExisting&&!job.autoNext?!['applied','checkout'].includes(prior):!!prior)throw Error();
    if(job.autoNext){
     phase=order+' · 신규 주문 예약';mark('상품');
     const booked=await api('prepareNext',{...args,reserve:true,cost:q.cost});
     if(dispatchSnapshot(booked)!==dispatchSnapshot(reservation))throw Error();
     args.reserved=true;
     await stable();
     phase=order+' · 주문서 이동';
    }
    await chrome.storage.local.set({[resumeKey]:'checkout'});
   }
   await inject(id,checkoutStep,spec,'open',p.login,true).catch(()=>null);
   // A buy click may return while the product document is still complete.
   // Wait only for the bound checkout, without submitting a second click.
   const isCheckout=t=>{
    if(t.active!==foreground||t.pinned||t.discarded)throw Error('작업 탭 변경');
    if(t.pendingUrl||t.status!=='complete'||!t.url?.startsWith('https://checkout.coupang.com/direct/checkout/'))return false;
    const u=new URL(t.url);
    if(u.searchParams.getAll('item[]').join(',')!==spec.vendor+':'+spec.quantity)throw Error('주문서 변경');
    return true;
   };
   if(chrome.tabs.onUpdated)await waitForDispatchPage(id,isCheckout,30000);
   else{
    for(let n=0;!isCheckout(await chrome.tabs.get(id));n++){
     if(n>=119)throw Error('공급처 페이지 지연');
     await delay(250);
    }
   }
   // Checkout may start another same-document load after the first complete event.
   const firstTab=await chrome.tabs.get(id);
   const destination=firstTab.url;
   if(!destination?.startsWith('https://checkout.coupang.com/direct/checkout/'))throw Error('주문서 변경');
   const settled=async()=>{
    for(let i=0;i<40;i++){
     const t=await chrome.tabs.get(id);
     if(t.url!==destination||t.pendingUrl&&t.pendingUrl!==destination||t.pinned||t.discarded||t.active!==foreground)throw Error('주문서 변경');
     if(!t.pendingUrl&&t.status==='complete')return;
     await delay(150);
    }
    throw Error('공급처 페이지 지연');
   };
   await settled();
   const url=(await owned()).url;
   const fresh=async()=>{
    if(job.editExisting){
     for(let n=0;n<30;n++){
      const t=await chrome.tabs.get(id);
      if(t.pendingUrl||t.url!==url||t.active!==foreground)throw Error('주문서 변경');
      if(t.status==='complete')break;
      await delay(200);
     }
    }
    await stable().catch(()=>{throw Error('배정 변경')});
    await settled();
    const tabs=await chrome.tabs.query({url:'https://checkout.coupang.com/*'});
    if(tabs.length!==1||tabs[0].id!==id||!url.startsWith('https://checkout.coupang.com/direct/checkout/')||(await owned()).url!==url)throw Error();
   };
   await fresh();
   phase=order+' · 주문서 대조';mark('주문서');
   const buyer=await inject(id,function(login){
    if(location.origin!=='https://checkout.coupang.com')return {state:'unknown'};
    const head=document.body.innerText.split(/받는사람정보|배송지|배송 정보|배송 요청사항|결제수단/)[0];
    const emails=[...new Set((head.toLowerCase().match(/[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}/g)||[]))];
    if(!/구매자|이메일/.test(head)||emails.length!==1)return {state:'unknown'};
    return {state:emails[0]===login.toLowerCase()?'matched':'mismatch'};
   },p.login);
   if(buyer.state==='mismatch'){await accountState(p,'mismatch');throw Error();}
   if(buyer.state==='matched')await accountState(p,'matched');
   if(!await remembered(p)||JSON.stringify(await expense())!==JSON.stringify(registered))throw Error();
   if(!foreground){await chrome.tabs.update(id,{active:true});foreground=true;await delay(600);await fresh();}
   mark('주문서확인');
   const result=await finishDirect(center,id,p,{...job,shop:first.shop,pairPreview:true,registered},amount,fresh,true,q.cost,undefined,mark);
   if(!result?.ready)return {note:phase+' · 결과 확인 필요 · 자동 결제 없음'};
   if(job.autoNext&&job.editExisting&&result.applied){
    phase='실주문 결제 연결';
    await linkBoundOrder({fresh,id,result,cost:q.cost,job,p,expense,registered,url,j,order,reservation,amount,api,center,mark});
   }
   if(job.editExisting&&result.applied)return {ready:true,applied:true,note:'기존 배송지 수정 및 주문서 확인 완료 · 미결제'+(args.autoNext?' · 실행기 '+((Date.now()-received)/1000).toFixed(1)+'초':'')};
   previous={url,spec:result.spec};
  }
  if(resumeKey)return {ready:true,note:'주문서 입력 확인 · 결제 금지 · 미결제'};
  return {note:'두 건 입력 확인 · 배송지 저장 및 결제 안 함 · 증빙 결과는 각 주문 참조'};
 }catch(e){
  const reason=/^(기존 주문 변경 |프로필 또는 기존 작업 변경|신규 주문 배정 변경|주문서 변경|작업 탭 변경|발주 사전 확인 거부|결제 연결 실패)/.test(e.message)?e.message:recoveryError(e);
  return {note:phase+' 확인 필요 · '+reason};
 }
 finally{
  if(args.autoNext){
   mark('종료');
   await chrome.storage.session.set({lastAutoTimingMs:times}).catch(()=>{});
   console.info('자동 준비 누적 시간(ms)',times);
   const stamp=new Date(received).toISOString();
   const elapsed=Object.entries(times).map(([label,ms])=>label+' '+ms+'ms').join(' · ');
   await inject(center,displayDispatchTiming,args.order+' · 실행기 수신 UTC '+stamp+' · 누적 '+elapsed).catch(()=>{});

  }
 }
}
function recoveryError(e){
 return ['미완료 주문서 확인 필요','발주 탭 확인 필요','발주 링크 확인 필요','공급처 페이지 지연','쿠팡 프로필 확인 필요'].includes(e?.message)?e.message:'복구 중지 · 연결 및 진행 상태 확인 필요';
}
async function reviewOpen(center,msg,open){
 let phase='발주 프로필';
 try{
 const api=(action,b={})=>inject(center,request,action,b);
 const view=await api('view'),p=view.profile,j=view.job;
 if(open.length!==0||!view.shopRunner||String(p.id)!==msg.profile||
   j?.state!=='CHECKING'||String(j.id)!==msg.job||j.vendor_no||view.automation?.held||!view.delivery||
   view.items?.length!==1||view.payment?.preferred&&
   (view.payment.preferred!=='MONEY'||String(view.payment.money_profile)!==msg.profile))throw Error();
 phase='대기 건';
 const list=await api('orders',{filter:'PENDING',page:1}),row=list.orders[0];
 if(list.total!==1||row?.operator_id!==view.id||row.assigned_shop!==view.shop||row.mall_code!=='CPKR'||row.products?.length!==1)throw Error();
 const req={profile:p.id,current:j.id,login:p.login,order:row.order_no,amount:Number(row.total_payment_price)};
 phase='배정 시각';
 const pre=await api('preflight',{...req,confirmed:true});
 if(!pre.revision||pre.amount!==req.amount)throw Error();
 const args={...req,reserved:true,revision:pre.revision};
 phase='예약 정보';
 const v=await api('prepareNext',args);
 const jobs=[{...view,moneyReview:true},{job:{order_no:req.order,id:'preview-'+v.work},items:[v.item],delivery:v.delivery,saleAmount:req.amount,preview:true,moneyReview:true}];
 return await previewPair(center,p,j,jobs,api,args,v);
 }catch{return {note:phase+' 확인 필요 · 중지'};}
}
function displayDispatchTiming(note){
 const box=document.getElementById('gm-runner-timing')||document.createElement('p');
 box.id='gm-runner-timing';box.textContent=note;document.body.prepend(box);return true;
}
function displayReview(note){
 const box=document.getElementById('gm-restart-status')||document.createElement('p');
 box.id='gm-restart-status';box.textContent=note;document.body.prepend(box);return true;
}
async function restart(center,profile,reviewJob){
 const views=await chrome.tabs.query({url:site+'/dispatch/*'});
 if(!/^[1-9]\d*$/.test(profile))throw Error();
 const peers=views.filter(t=>t.id!==center&&new URL(t.url).searchParams.get('profile')===profile);
 if(peers.length){
  const other=peers[0],base=site+'/dispatch/?profile='+profile;
  if(peers.length!==1||![base,base+'#recover'].includes(other.url))
   return {note:'기존 주문 창 확인 필요 · 중복 실행 중지'};
  const current=await inject(other.id,request,'view').catch(()=>null);
  if(String(current?.profile?.id)!==profile||current.profile.mall!=='CPKR')
   return {note:'기존 발주센터의 로그인과 프로필을 확인하세요.'};
  await chrome.tabs.update(other.id,{active:true});
  if(other.windowId!=null)await chrome.windows.update(other.windowId,{focused:true});
  if((await chrome.tabs.get(center)).url!==base+'#recover')throw Error();
  await chrome.tabs.remove(center);
  center=other.id;
 }
 const view=await inject(center,request,'view').catch(()=>null);
 if(!view)return {note:'발주센터 로그인 후 복구를 계속합니다.',login:true};
 const p=view.profile;
 if(!p||String(p.id)!==profile||p.mall!=='CPKR')return {note:'등록된 쿠팡 프로필을 확인하세요.'};
 if((await chrome.tabs.query({url:['https://checkout.coupang.com/*','https://order.coupang.com/checkout/*']})).length>1)return {note:'미완료 주문서 여러 건 · 중복 준비 중지'};
 const state=await startupSession(p);
 if(state!=='matched')await inject(center,displayWatch,sessionText[state]).catch(()=>{});
 const note=sessionText[state];
 if(reviewJob&&(String(view.job?.id)!==reviewJob||view.job?.state!=='CHECKING'||!await remembered(p)||
    (view.payment?.preferred&&(view.payment.preferred!=='MONEY'||String(view.payment.money_profile)!==profile))||
    (await chrome.tabs.query({url:'https://checkout.coupang.com/*'})).length))
  return {note:'진행 건·지정 수단·기존 주문서 확인 필요'};
 if(view.job){
  const job=String(view.job.id),key='prepared-'+job;
  const saved=(await chrome.storage.local.get(key))[key];
  if(view.job.state==='CHECKING'&&state==='matched'&&view.delivery&&view.shopRunner&&
     !view.automation?.held&&saved==='review'&&view.items?.length===1&&view.job.mall==='CPKR'&&
     !view.job.vendor_no&&Number(view.items[0].quantity)===1&&/^\d+(?:\.\d+)?kg\s*×\s*1개$/i.test(view.items[0].option_value)){
   const order=view.job.order_no,amount=Number(view.saleAmount);
   const pending=await chrome.tabs.query({url:'https://checkout.coupang.com/*'});
   if(pending.length){
    const t=pending[0],line=view.items[0],spec={name:line.product_name,option:line.option_value,vendor:line.pi_ii_vi.split('_').pop(),quantity:1,amount};
    if(pending.length!==1||t.active||t.pendingUrl||!t.url?.startsWith('https://checkout.coupang.com/direct/checkout/')||!await remembered(p))
     return {note:'열린 주문서 확인 필요 · 새 주문서 중복 생성 방지'};
    let verified;
    for(let n=0;n<4;n++){
     verified=await inject(t.id,directPage,spec,'verify').catch(()=>null);
     if(verified?.cost)break;
     await delay(550);
    }
    if(!verified?.cost){
     return {note:order+' · 기존 주문서 확인 필요 · '+(verified?.error||'페이지 연결')+' · 다음 주문 대기'};
    }
    return {note:order+' · 기존 주문서 유지 · 자동 결제 없음'};
   }
   const rows=(await inject(center,request,'orders',{query:order,filter:'ACTIVE'})).orders.filter(o=>o.order_no===order&&o.mall_code==='CPKR');
   if(rows.length!==1||rows[0].products?.length!==1||Number(rows[0].total_payment_price)!==amount)return {note:'기존 주문 금액 또는 품목 대조 필요'};
   const guard='resume-review:'+job;
   if((await chrome.storage.session.get(guard))[guard])return {note:'이번 세션에 이미 준비한 주문입니다. 주문서를 확인하세요.'};
   const vendor=view.items[0].pi_ii_vi.split('_').pop();
   if(!await absentFromOrders(p,vendor,view.items[0].product_name,view.items[0].option_value))
    return {note:'쿠팡 구매내역 확인 필요 · 같은 옵션 재진입 보류'};
   await chrome.storage.session.set({[guard]:true});
   await addressOnly({order,amount,profile:p,center,line:rows[0].products[0],resumeJob:job,fromProduct:true,moneyReview:!!reviewJob});
   return {note:order+' · 배송지 준비 결과를 확인하세요. 자동 결제 없음'};
  }
  if(!reviewJob&&view.job.state==='CHECKING'&&view.automation&&saved==='login'&&state==='matched'){
   await handle(center,job);
   return {note:note+' · 복구 결과를 확인하세요.'};
  }
  return {note:note+' · 진행 주문은 자동 반복하지 않습니다. 공급처 주문 내역 확인 필요'};
 }
 return {note};
}
async function compareForProfile(id,p,spec,fresh){
 const guard=async()=>{
  await fresh();
  if(!await remembered(p)||await accountState(p,await inject(id,coupangSession,p.login))!=='matched')throw Error();
 };
 await guard();
 return scanPacks(id,spec,guard);
}
function displayComparison(order,message){
 const box=document.getElementById('gm-pack-comparison')||document.createElement('aside');
 box.id='gm-pack-comparison';box.setAttribute('role','status');
 box.style.cssText='white-space:pre-line;padding:12px;background:#e0f2fe;color:#143451';
 box.textContent='주문 '+order+' · 자동 수량 비교\n'+message;
 document.body.prepend(box);
 return true;
}
async function handle(center,job,attempt=0){
 const api=(action,body={})=>inject(center,request,action,body);
 const first=await api('view'),p=first.profile;
 if(!p||String(first.job?.id)!==job||first.job.state!=='CHECKING'||!first.automation||first.automation.held||!first.delivery)return;
 const report=b=>api('report',{profile:p.id,login:p.login,job,...b});
 const fresh=async()=>{
  const v=await api('view');
  if(String(v.job?.id)!==job||v.job.state!=='CHECKING'||v.profile?.login!==p.login||v.profile?.id!==p.id||
    JSON.stringify([v.items,v.delivery])!==JSON.stringify([first.items,first.delivery])||!(await report({probe:true})).enabled)
   throw Error('작업 변경 또는 자동 준비 중지');
 };
 const key='prepared-'+job;
 const store=chrome.storage.local;
 const saved=(await store.get(key))[key];
 if(saved&&saved!=='login')return;
 const mark=phase=>store.set({[key]:phase});
 let reason='공급처 화면 확인 필요';
 try{
  if(p.mall==='CPKR'&&first.items.length>1&&first.shopRunner){
   reason='다품목 장바구니 또는 주문서 확인 필요';
   await fresh();await mark('multi');
   const order=(await api('orders',{filter:'ACTIVE',query:first.job.order_no,runnerLinks:true})).orders.find(o=>o.order_no===first.job.order_no&&o.mall_code==='CPKR');
   if(order?.products?.length!==first.items.length||+order.total_payment_price!==+first.saleAmount)throw Error();
   await multiRun(center,p,order,fresh,note=>inject(center,displayReview,order.order_no+' · '+note));
   return;
  }
  if(first.items.length!==1){reason='여러 품목 합배송은 직접 확인하세요.';throw Error();}
  const spec=productSpec(p.mall,first.items[0]);
  await fresh();
  reason='기존 발주 탭 또는 미완료 주문서 확인 필요';
  await mark('login');
  const {id}=await orderTab(p,spec.url);
  reason='공급처 화면 확인 필요';
  await loaded(id);await fresh();
  if(p.mall==='CPKR'){
   const state=await accountState(p,await recoverLogin(id,p.login));
   if(!['matched','signed'].includes(state)){reason=sessionText[state];throw Error();}
   if((await chrome.tabs.get(id)).url!==spec.url){
    const currentTab=await chrome.tabs.get(id);
    if(!currentTab.url?.startsWith('https://www.coupang.com/'))throw Error();
    await chrome.tabs.update(id,{url:spec.url});await loaded(id);
   }
   await fresh();
  }
  let result=await inject(id,prepare,spec);
  if(result.optionUrl){
   const u=new URL(result.optionUrl);
   if(u.origin!=='https://www.coupang.com'||u.username||u.password||u.pathname.replace(/\/$/,'')!=='/vp/products/'+spec.product||
     u.searchParams.getAll('itemId').join(',')!==spec.id||u.searchParams.getAll('vendorItemId').join(',')!==spec.vendor)throw Error();
   await fresh();await chrome.tabs.update(id,{url:u.href});await loaded(id);await fresh();
   result=await inject(id,prepare,spec);
  }
  if(!result.ok){reason='상품·수량 또는 옵션 확인 필요';throw Error();}
  await fresh();
  if(p.mall==='CPKR'){
   const actual=await accountState(p,await inject(id,coupangSession,p.login));
   if(actual!=='matched'){reason=sessionText[actual];throw Error();}
   reason='주문 옵션의 상세 가격을 확인할 수 없어 발주 중지';
   const item=first.items[0];
   const product={name:item.product_name,option:item.option_value,quantity:item.quantity};
   const quote=await detailPrice(id,spec,product);
   if(!await remembered(p)||await accountState(p,await inject(id,coupangSession,p.login))!=='matched')throw Error();
   if((await report(quote)).detailApproved!==true){await mark('hold');return;}
   if(quote.detail.sku!==quote.detail.observedSku){
    reason='주문 수량의 옵션 번호와 저장된 번호가 다릅니다. 발주 중지';throw Error();
   }
   reason='수량 비교 중 계정 또는 주문 변경 · 확인 필요';
   const comparison=await compareForProfile(id,p,spec,fresh);
   await fresh();
   await inject(center,displayComparison,first.job.order_no,comparison);
   const latest=await detailPrice(id,spec,product);
   if(latest.detail.sku!==latest.detail.observedSku)throw Error();
   if((await report(latest)).detailApproved!==true){await mark('hold');return;}
  }
  reason='계정과 주문서 이동 버튼을 확인하세요.';
  await fresh();
  const checkout=async step=>{
   const trusted=p.mall==='CPKR'&&await remembered(p);
   const result=await inject(id,checkoutStep,spec,step,p.login,trusted);
   if(result.invalidate)await chrome.storage.session.remove(proofKey);
   return result;
  };
  await mark('checkout');
  if(!(await checkout('open')).ok)throw Error();
  await loaded(id);await fresh();
  reason='상품, 계정, 배송비 포함 총액 확인 필요';
  if(p.mall==='CPKR'&&first.saleAmount&&(await chrome.tabs.get(id)).url?.startsWith('https://checkout.coupang.com/direct/checkout/')){
   const amount=Number(first.items[0].quantity)===1?Number(first.saleAmount):0;
   if(!amount||first.items[0].pi_ii_vi.split('_').pop()!==String(spec.vendor))throw Error();
   return finishDirect(center,id,p,first,amount,fresh,false,undefined,async cost=>(await report({cost,estimate:true})).okToVerify);
  }
  const quote=await checkout('quote');
  if(!quote.cost)throw Error();
  const margin=await report({cost:quote.cost,estimate:true});
  if(!margin.okToVerify)return;
  await fresh();
  if(p.mall==='CPKR'&&await deliverySlot(p)){reason='전용 배송지 수정 미지원 주문서';throw Error();}
  reason='새 배송지 양식을 확인하세요.';
  if(!(await checkout('address')).ok)throw Error();
  await delay(800);await fresh();
  if(!(await checkout('form')).ok)throw Error();
  reason='배송지 입력 전 상품·계정 또는 결제 총액 변경 · 재확인 필요';
  if((await checkout('quote')).cost!==quote.cost)throw Error();
  await fresh();
  reason='새 배송지 입력 결과 확인 필요';
  const done=await inject(id,prepare,{delivery:first.delivery,mall:p.mall});
  if(!done.ok)throw Error();
  await fresh();
  reason='배송지 입력 후 상품·계정 또는 결제 총액 변경 · 저장 및 결제 금지';
  if((await checkout('quote')).cost!==quote.cost)throw Error();
  await fresh();
  await mark('review');
  await report({cost:quote.cost});
  if(p.mall==='CPKR')await bindPaidTab(center,id,p,first.job,quote.cost);
 }catch(e){
  if(attempt<2&&['공급처 페이지 지연','Failed to fetch','NetworkError when attempting to fetch resource.'].includes(e?.message)&&
     (await store.get(key))[key]==='login'){
   await delay(1000*(attempt+1));
   return handle(center,job,attempt+1);
  }
  await report({reason});
 }
}

// Bind the exact checkout tab, not the last open order or the active browser tab.
async function bindPaidTab(center,id,p,j,cost){
 if(!j||!Number.isSafeInteger(cost)||cost<=0)return;
 const u=new URL((await chrome.tabs.get(id)).url);
 const checkout=checkoutNumber(u);
 if(!checkout)return inject(center,displayWatch,j.order_no+' · 주문서 번호 확인 불가 · 결제 결과 직접 대조 필요');
 const body={profile:p.id,login:p.login,order:j.order_no,job:j.id,checkout,cost};
 const schedule=await inject(id,function(checkout){
  if(location.origin!=='https://checkout.coupang.com'||location.pathname!=='/direct/checkout/'+checkout)return {};
  const text=document.body.innerText.split('결제수단')[0];
  const dates=[...text.matchAll(/(?:^|\s)(\d{1,2}\/\d{1,2})\s*도착\s*예정/g)];
  return dates.length===1?{arrival:dates[0][1]}:{};
 },checkout).catch(()=>({}));
 if(schedule.arrival)body.arrival=schedule.arrival;
 const bound=await inject(center,request,'bindCheckout',body);
 await chrome.storage.session.set({['receipt:'+id]:{body,center,expires:Date.now()+7200000}});
 if(bound.payment){
  const note=await inject(id,selectFunding,bound.payment);
  await inject(center,displayWatch,note);
 }
}
function selectFunding(pref){
 const card=pref.preferred==='CARD';
 const label=card?pref.issuer+' 법인카드 끝 '+pref.last4+' 일시불':'쿠페이머니';
 const rx=card?/^(?:신용(?:카드)?[·\/ㆍ,]?체크카드|신용카드|법인카드|신용[\/]체크카드)$/ : /^쿠페이머니(?:[\d,]+원)?$/;
 const radios=Array.from(document.querySelectorAll('input[type=radio]')).filter(x=>{
  if(x.disabled||x.checked&&x.hidden)return false;
  return Array.from(x.labels||[]).some(el=>el.getClientRects().length&&rx.test(el.innerText.replace(/\s/g,'')));
 });
 if(radios.length===1&&!radios[0].checked)radios[0].click();
 const msg='지정 결제수단 · '+label+' · '+(radios.length===1&&radios[0].checked?'수단 선택됨 · 상세 확인 필요':'자동 선택 보류 · 직접 선택 필요')+' · 다른 수단으로 결제하지 마세요.';
 const box=document.getElementById('gm-payment-guide')||document.createElement('div');
 box.id='gm-payment-guide';box.setAttribute('role','status');box.textContent=msg;
 box.style.cssText='position:sticky;top:0;background:#fff2cc;color:#452b00;padding:12px;text-align:center;z-index:999';
 document.body.prepend(box);
 return msg;
}
function checkoutNumber(u){
 if(!['https://checkout.coupang.com','https://mc.coupang.com','https://order.coupang.com'].includes(u.origin))return;
 return u.pathname.match(/\/checkout\/([1-9]\d{6,24})\/?$/)?.[1]||u.searchParams.get('checkoutId')?.match(/^[1-9]\d{6,24}$/)?.[0];
}
function readPaidReceipt(checkout){
 const u=new URL(location.href);
 if(u.origin!=='https://mc.coupang.com'||u.pathname!=='/ssr/desktop/thank-you'||
    u.searchParams.getAll('checkoutId').join(',')!==checkout)return;
 const vendor=u.searchParams.getAll('orderId').join(',');
 if(!/^[1-9]\d{8,24}$/.test(vendor))return;
 const text=document.body.innerText.split(/함께 구매|추천 상품|주문 상세보기/)[0];
 if(!/주문이\s*완료/.test(text)||/결제\s*(실패|대기)|입금\s*대기|미결제|취소된 주문/.test(text))return;
 const totals=[...text.matchAll(/총\s*결제\s*금액[^\d원]{0,70}([\d,]+)\s*원/g)];
 if(totals.length!==1||!/(카드|일시불|쿠페이\s*머니)/.test(totals[0][0]))return;
 const dates=[...text.matchAll(/(?:^|\s)(\d{1,2}\/\d{1,2})\s*도착\s*예정/g)];
 return {vendor,cost:Number(totals[0][1].replaceAll(',','')),...(dates.length===1?{receiptArrival:dates[0][1]}:{})};
}
async function attachReceipt(id,checkout,prompt){
 if(!checkout)return false;
 const key='receipt:'+id,existing=(await chrome.storage.session.get(key))[key];
 if(existing&&existing.body.checkout!==checkout)return false;
 const tabs=await chrome.tabs.query({url:site+'/dispatch/*'});
 for(const t of tabs){
  if(t.discarded||t.pendingUrl||t.status!=='complete')continue;
  const result=await inject(t.id,request,prompt?'paymentPrompt':'receiptBinding',{checkout}).catch(()=>null);
  const body=result?.binding;
  if(prompt&&!body)await inject(id,authStatus,'인증 대기 연결 확인 필요 · '+(result?.status||'실행센터 미연결')).catch(()=>{});
  if(!body||body.checkout!==checkout||existing&&(existing.body.order!==body.order||existing.body.cost!==body.cost))continue;
  await chrome.storage.session.set({[key]:{body,center:t.id,expires:Date.now()+7200000}});
  if(prompt)await inject(id,authStatus,body.order+' · 추가 인증 대기 · 결과 자동 확인 연결됨').catch(()=>{});
  if(prompt)await inject(t.id,displayWatch,body.order+' · 쿠팡 추가 인증 대기 · 기존 창에서 인증만 진행하세요').catch(()=>{});
  return true;
 }
 return false;
}
// Restore the listener on update without reloading the checkout or sending any payment request.
function authStatus(note){
 if(location.origin!=='https://checkout.coupang.com')return;
 const el=document.getElementById('gm-auth-status')||document.createElement('div');
 el.id='gm-auth-status';el.setAttribute('role','status');el.textContent=note;
 el.style.cssText='position:fixed;bottom:4px;left:4px;pointer-events:none;color:#fff;background:#164264;padding:6px;z-index:10000';
 if(!el.isConnected)document.body.append(el);
 return true;
}
async function resumeAuthWatch(){
 const tabs=await chrome.tabs.query({url:'https://checkout.coupang.com/direct/checkout/*'});
 for(const t of tabs)if(!t.discarded&&!t.pendingUrl){
  const result=await chrome.scripting.executeScript({target:{tabId:t.id,allFrames:true},files:['auth-watch.js']}).catch(()=>[]);
  if(!result.some(r=>r.result==='listening'))await inject(t.id,authStatus,'기존 주문서 인증 감지 연결 확인 필요 · '+result.length).catch(()=>{});
 }
}
async function capturePaidTab(id){
 const key='receipt:'+id;
 let binding=(await chrome.storage.session.get(key))[key];
 if(!binding||!(await chrome.tabs.get(binding.center).catch(()=>null))?.url?.startsWith(site+'/dispatch/')){
  const u=new URL((await chrome.tabs.get(id)).url);
  if(u.origin!=='https://mc.coupang.com'||u.pathname!=='/ssr/desktop/thank-you'||!await attachReceipt(id,checkoutNumber(u),false))return;
  binding=(await chrome.storage.session.get(key))[key];
 }
 const {body,center,expires}=binding;
 if(!(await chrome.tabs.get(center).catch(()=>null))?.url?.startsWith(site+'/dispatch/'))return;
 const show=msg=>inject(center,displayWatch,body.order+' · '+msg).catch(()=>{});
 try{
  if(expires<Date.now())throw Error();
  let receipt;
  for(let n=0;n<10&&!receipt;n++){
   receipt=await inject(id,readPaidReceipt,body.checkout).catch(()=>null);
   if(!receipt)await delay(500);
  }
  if(!receipt||receipt.cost!==body.cost)throw Error();
  if(!(await chrome.tabs.get(center)).url?.startsWith(site+'/dispatch/'))return;
  const saved=await inject(center,request,'receipt',{...body,...receipt});
  if(saved.vendor!==receipt.vendor||saved.order!==body.order)throw Error();
  const slotKey='dispatch-work:CPKR',slot=(await chrome.storage.session.get(slotKey))[slotKey];
  const paidUrl=(await chrome.tabs.get(id)).url;
  if(slot?.id===id&&paidUrl?.startsWith('https://mc.coupang.com/ssr/desktop/thank-you?')&&
     new URL(paidUrl).searchParams.get('orderId')===receipt.vendor)
   await chrome.storage.session.set({[slotKey]:{...slot,paidUrl}});
  await chrome.storage.session.remove(key);
  await inject(center,()=>{window.dispatchEvent(new CustomEvent('gm-dispatch-live',{detail:'sync'}));return true;}).catch(()=>{});
  await show('본사 발주 완료 · 쿠팡 '+saved.vendor+' · '+receipt.cost+'원');
 }catch{await show('결제 결과 대조 필요 · 재결제 금지');}
}
chrome.tabs?.onUpdated?.addListener((id,change,tab)=>{
 if(change.status==='complete'&&tab.url?.startsWith('https://mc.coupang.com/ssr/desktop/thank-you?'))
  serial(()=>capturePaidTab(id));
});
chrome.tabs?.onRemoved?.addListener(id=>chrome.storage.session.remove('receipt:'+id));

// Customer history can only request a tracking read. Never reuse a checkout or navigate a user tab.
function trackingLink(raw,job){
 try{
  const u=new URL(raw),get=k=>u.searchParams.getAll(k).join(',');
  if(u.origin!=='https://mc.coupang.com'||u.pathname!=='/ssr/desktop/shiptrack'||
   get('orderId')!==job.vendor||get('vendorItemIds')!==job.item||
   !/^[1-9]\d{6,24}$/.test(get('invoiceNumber'))||job.invoice&&get('invoiceNumber')!==job.invoice)return;

  for(const k of ['orderId','shipmentBoxId','invoiceNumber','vendorItemIds','freshFirstOrderId']){
   const x=get(k);
   if(x&&!/^\d{1,25}$/.test(x))return;

  }
  if(u.username||u.password)return;
  return u.origin+u.pathname+u.search;
 }catch{}
}
async function lookupShipment(job){
 const root='https://mc.coupang.com/ssr/desktop/',key='track:'+job.vendor;
 const cached=(await chrome.storage.local.get(key))[key];
 const tabs=await chrome.tabs.query({url:root+'shiptrack*'});
 let link=[cached?.expires>Date.now()?cached.link:null,...tabs.map(t=>t.url)].map(u=>trackingLink(u,job)).find(Boolean);
 const detail=root+'order/'+job.vendor;
 const {id}=await chrome.tabs.create({active:false,url:(link||detail)+'#gm-shipment-read'});
 try{
  await loaded(id);
  if(!link){
   const links=await inject(id,path=>location.href.split('#')[0]===path?
    [...document.links].map(a=>a.href).filter(u=>u.includes('/shiptrack?')):[],detail);
   link=links.map(u=>trackingLink(u,job)).find(Boolean);
   if(!link)throw Error('tracking');
   await chrome.tabs.update(id,{url:link+'#gm-shipment-read'});
   await loaded(id);
  }
  for(let n=0;n<8;n++){
   const page=await inject(id,()=>location.pathname==='/ssr/desktop/shiptrack'?
    {url:location.href,text:document.body.innerText}:{});
   if(/Access Denied/i.test(page.text||'')){
    await chrome.storage.local.remove(key);
    throw Error('배송조회 접근 거부');
   }
   if(!trackingLink(page.url,job))throw Error('link');
   const data=readShipment(page.url,page.text);
   if(data){
    if(data.stage==='delivered')await chrome.storage.local.remove(key);
    else await chrome.storage.local.set({[key]:{link,expires:Date.now()+14*86400000}});
    return data;
   }
   await delay(350);
  }
  throw Error('format');
 }finally{
  const tab=await chrome.tabs.get(id).catch(()=>null);
  if(tab&&!tab.active&&tab.url?.endsWith('#gm-shipment-read'))await chrome.tabs.remove(id);
 }
}
let trackingActive=false;
function onTracking(msg,sender,reply){
 if(!msg?.gmTracking||sender.id!==chrome.runtime.id||sender.frameId!==0||!sender.tab||!sender.url?.startsWith(site+'/dispatch/'))return;
 if(trackingActive){reply({busy:true});return}
 trackingActive=true;
 (async()=>{
  const id=sender.tab.id,job=await inject(id,request,'shipmentNext',{});
  if(job.status)return {offline:true,code:job.status};
  if(!job.vendor)return {};
  if(![job.vendor,job.item].every(v=>/^[1-9]\d{6,24}$/.test(v)))return {};
  try{
   const data=await lookupShipment(job);
   const saved=await inject(id,request,'runnerShipment',data).catch(()=>{throw Error('저장 거부')});
   if(saved.stage!==data.stage)throw Error();
   return {note:'마이쇼핑 배송조회 완료 · '+data.invoice+' · '+({shipped:'배송시작',in_transit:'배송중',delivered:'배송완료'})[data.stage]+' · '+(data.arrival||'')};
  }catch(e){return {note:'마이쇼핑 배송조회 보류 · '+(job.invoice||'송장 대기')+' · '+(e.message==='배송조회 접근 거부'?e.message:e.message==='tracking'?'배송 링크 대기':e.message==='저장 거부'?'주문 정보 대조 필요':'쿠팡 배송정보 확인 필요')}}
 })().then(reply,()=>reply({offline:true,code:'브라우저'})).finally(()=>{trackingActive=false});
 return true;
}

// Wake only existing dispatch pages. The page checks armed state and the
// server verifies session, assignment and payment policy on each poll.
if(chrome.alarms){
 const pulse='gm-dispatch-background';
 const schedule=()=>chrome.alarms.create(pulse,{periodInMinutes:0.5});
 chrome.runtime.onInstalled.addListener(schedule);
 resumeAuthWatch().catch(()=>{});
 chrome.runtime.onStartup.addListener(schedule);
 chrome.alarms.get(pulse).then(a=>{if(!a)schedule()});
 chrome.alarms.onAlarm.addListener(async a=>{
  if(a.name!==pulse)return;
  const tabs=await chrome.tabs.query({url:site+'/dispatch/*'});
  for(const t of tabs){
   if(t.discarded||t.status!=='complete'||t.pendingUrl)continue;
   await chrome.scripting.executeScript({target:{tabId:t.id},func:()=>{
    if(location.pathname==='/dispatch/'&&document.hidden&&document.documentElement.hasAttribute('data-dispatch-next'))
     window.dispatchEvent(new Event('gm-runner-tick'));
   }}).catch(()=>{});
  }
 });
}
