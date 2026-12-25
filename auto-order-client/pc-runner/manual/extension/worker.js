'use strict';
importScripts('prepare.js','checkout.js');
const site='https://port-0-glomart-api-v2-mordwrnh222b6c36.sel3.cloudtype.app';
const delay=ms=>new Promise(r=>setTimeout(r,ms));
let busy=false;
chrome.runtime.onMessage.addListener((msg,sender,respond)=>{
 if(busy||!sender.tab||sender.frameId!==0||sender.origin!==site||new URL(sender.url).pathname!=='/dispatch/'||!/^\d+$/.test(msg.job))return false;
 busy=true;
 handle(sender.tab.id,msg.job).catch(()=>{}).finally(()=>{busy=false;respond({finished:true});});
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
async function loaded(id){
 await delay(600);
 for(let i=0;i<35;i++){
  const t=await chrome.tabs.get(id);
  if(t.status==='complete'&&t.url?.startsWith('https://'))return;
  await delay(400);
 }
 throw Error('공급처 페이지 지연');
}
async function handle(center,job){
 const api=(action,body={})=>inject(center,request,action,body);
 const first=await api('view'),p=first.profile;
 if(!p||String(first.job?.id)!==job||first.job.state!=='CHECKING'||!first.automation||!first.delivery)return;
 const report=b=>api('report',{profile:p.id,login:p.login,job,...b});
 const fresh=async()=>{
  const v=await api('view');
  if(String(v.job?.id)!==job||v.job.state!=='CHECKING'||v.profile?.login!==p.login||v.profile?.id!==p.id||
    JSON.stringify([v.items,v.delivery])!==JSON.stringify([first.items,first.delivery])||!(await report({probe:true})).enabled)
   throw Error('작업 변경 또는 자동 준비 중지');
 };
 const key='prepared-'+job;
 if((await chrome.storage.session.get(key))[key])return;
 await chrome.storage.session.set({[key]:true});
 let reason='공급처 화면 확인 필요';
 try{
  if(first.items.length!==1){reason='여러 품목 합배송은 직접 확인하세요.';throw Error();}
  const spec=productSpec(p.mall,first.items[0]);
  await fresh();
  const {id}=await chrome.tabs.create({url:spec.url,active:false});
  await loaded(id);await fresh();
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
  reason='계정과 주문서 이동 버튼을 확인하세요.';
  if(!(await inject(id,checkoutStep,spec,'open',p.login)).ok)throw Error();
  await loaded(id);await fresh();
  reason='상품, 계정, 배송비 포함 총액 확인 필요';
  const quote=await inject(id,checkoutStep,spec,'quote',p.login);
  if(!quote.cost)throw Error();
  const margin=await report({cost:quote.cost,estimate:true});
  if(!margin.okToVerify)return;
  await fresh();
  reason='새 배송지 양식을 확인하세요.';
  if(!(await inject(id,checkoutStep,spec,'address',p.login)).ok)throw Error();
  await delay(800);await fresh();
  if(!(await inject(id,checkoutStep,spec,'form',p.login)).ok)throw Error();
  const done=await inject(id,prepare,{delivery:first.delivery,mall:p.mall});
  if(!done.ok)throw Error();
  await fresh();
  await report({cost:quote.cost});
 }catch{await report({reason});}
}
