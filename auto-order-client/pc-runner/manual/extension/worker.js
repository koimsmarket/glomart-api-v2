'use strict';
importScripts('prepare.js','checkout.js','recovery.js','offer_rules.js','offer_scan.js');
const site='https://port-0-glomart-api-v2-mordwrnh222b6c36.sel3.cloudtype.app';
const delay=ms=>new Promise(r=>setTimeout(r,ms));
let pending=Promise.resolve();
function serial(fn){
 const task=pending.then(fn);
 pending=task.catch(()=>{});
 return task;
}
chrome.runtime.onMessage.addListener((msg,sender,respond)=>{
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
 if(msg.recover&&sender.tab&&sender.frameId===0&&sender.origin===site&&sender.url.startsWith(site+'/dispatch/?profile=')&&sender.url.endsWith('#recover')){
  serial(()=>restart(sender.tab.id,new URL(sender.url).searchParams.get('profile'))).then(respond,()=>respond({note:'복구 중지 · 발주센터와 쿠팡 로그인 확인 필요'}));
  return true;
 }
 if(!sender.tab||sender.frameId!==0||sender.origin!==site||new URL(sender.url).pathname!=='/dispatch/'||!/^\d+$/.test(msg.job))return false;
 serial(()=>handle(sender.tab.id,msg.job)).then(()=>respond({finished:true}),()=>respond({finished:false}));
 return true;
});
async function inject(tabId,func,...args){
 const [r]=await chrome.scripting.executeScript({target:{tabId},func,args});
 if(!r?.result)throw Error('공급처 탭이나 발주센터 연결을 확인하세요.');
 return r.result;
}
async function request(action,body){
 const r=await fetch('/api/dispatch/'+action,{method:'POST',headers:{'Content-Type':'application/json'},cache:'no-store',redirect:'error',body:JSON.stringify(body)});
 return r.ok?await r.json():null;
}
   async function detailPrice(id,spec){
    const row=offerRules.parse(await inject(id,readCoupangOffers));
    if(!row||row.group!==spec.product||row.item!==spec.id||row.vendor!==spec.vendor)throw Error();
    const cost=row.price*spec.quantity;
    if(!Number.isSafeInteger(cost)||cost<=0)throw Error();
    return {cost,detail:{sku:[spec.product,spec.id,spec.vendor].join('_'),quantity:spec.quantity,unitPrice:row.price}};
   };

async function priceOnly({order,amount,profile:p}){
 const centers=await chrome.tabs.query({url:site+'/dispatch/*'});
 if(centers.length!==1||!await remembered(p))throw Error();
 const call=extra=>inject(centers[0].id,request,'preflight',{order,amount,profile:p.id,login:p.login,confirmed:true,...extra});
 const {item,revision}=await call({});
 const spec=productSpec('CPKR',item);
 const {id}=await chrome.tabs.create({url:spec.url,active:false});
 await loaded(id);
 if(!await remembered(p)||await accountState(p,await inject(id,coupangSession,p.login))!=='matched')return '쿠팡 계정 확인 필요 · 발주 중지';
 const quote=await detailPrice(id,spec);
 if(!await remembered(p))throw Error();
 const result=await call({...quote,revision,product_url:item.product_url});
 return order+' · 발주가 '+quote.cost.toLocaleString('ko-KR')+'원 · '+result.note;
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
async function restart(center,profile){
 const views=await chrome.tabs.query({url:site+'/dispatch/*'});
 if(views.some(t=>t.id!==center&&new URL(t.url).searchParams.get('profile')===profile))
  return {note:'이미 열린 발주센터가 있습니다. 중복 창을 닫아 주세요.'};
 const view=await inject(center,request,'view').catch(()=>null);
 if(!view)return {note:'발주센터 로그인 후 복구를 계속합니다.',login:true};
 const p=view.profile;
 if(!p||String(p.id)!==profile||p.mall!=='CPKR')return {note:'등록된 쿠팡 프로필을 확인하세요.'};
 const tab=await chrome.tabs.create({active:false,url:'https://www.coupang.com/'});
 await loaded(tab.id);
 const state=await accountState(p,await recoverLogin(tab.id,p.login));
 const note=sessionText[state];
 if(view.job){
  const job=String(view.job.id),key='prepared-'+job;
  const saved=(await chrome.storage.local.get(key))[key];
  if(view.job.state==='CHECKING'&&view.automation&&saved==='login'&&state==='matched'){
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
async function handle(center,job){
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
  if(first.items.length!==1){reason='여러 품목 합배송은 직접 확인하세요.';throw Error();}
  const spec=productSpec(p.mall,first.items[0]);
  await fresh();
  await mark('login');
  const {id}=await chrome.tabs.create({url:spec.url,active:false});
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
   const quote=await detailPrice(id,spec);
   if((await report(quote)).detailApproved!==true){await mark('hold');return;}
   reason='수량 비교 중 계정 또는 주문 변경 · 확인 필요';
   const comparison=await compareForProfile(id,p,spec,fresh);
   await fresh();
   await inject(center,displayComparison,first.job.order_no,comparison);
   const latest=await detailPrice(id,spec);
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
  const quote=await checkout('quote');
  if(!quote.cost)throw Error();
  const margin=await report({cost:quote.cost,estimate:true});
  if(!margin.okToVerify)return;
  await fresh();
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
 }catch{await report({reason});}
}
