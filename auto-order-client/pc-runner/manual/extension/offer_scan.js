'use strict';
// Only on the temporary comparison tab. Never click on the actual order tab.
function selectPack(group,item,vendor,units,price){
 const url=new URL(location.href);
 if(url.origin!=='https://www.coupang.com'||url.pathname.replace(/\/$/,'')!=='/vp/products/'+group||
    url.searchParams.get('itemId')!==item||url.searchParams.get('vendorItemId')!==vendor)return false;
 const visible=e=>e.getClientRects().length&&getComputedStyle(e).visibility!=='hidden';
 const label=units+'개',amount=price.toLocaleString('ko-KR')+'원';
 const rows=Array.from(document.querySelectorAll('span,div,strong,label,li,em,b,p')).filter(e=>
  e.textContent.trim().replace(/\s/g,'')===label&&visible(e)&&
  !Array.from(e.children).some(c=>c.textContent.trim().replace(/\s/g,'')===label));
 const targets=rows.filter(e=>{
  if(e.closest('a,button,form,[role=button],[contenteditable]'))return false;
  let row=e;
  for(let i=0;i<7&&row;i++,row=row.parentElement){
   const text=row.innerText||'';
   if(text.length>240||/구매하기|바로구매|주문하기|결제|장바구니/.test(text))return false;
   if(!text.includes(amount))continue;
   const labels=text.split('\n').filter(s=>/^\s*\d+\s*개\s*$/.test(s));
   if(labels.length!==1||!row.parentElement)return false;
   for(let parent=row.parentElement,j=0;j<7&&parent;j++,parent=parent.parentElement){
    const block=parent.innerText||'';
    if(block.length>4000)return false;
    if(/총\s*수량\s*배송비\s*포함/.test(block))return true;
   }
   return false;
  }
  return false;
 });
 if(targets.length!==1)return false;
 targets[0].click();
 return true;
}

async function scanPacks(tabId,expected,guard,adapter){
 const tabs=adapter?.tabs||chrome.tabs;
 const rules=adapter?.rules||offerRules;
 const readOffers=adapter?.read||readCoupangOffers;
 const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms));
 const execute=adapter?.execute|| (async(id,func,...args)=>{
  const [out]=await chrome.scripting.executeScript({target:{tabId:id},func,args});
  return out?.result;
 });
 const original=await tabs.get(tabId);
 const raw=await execute(tabId,readOffers);
 const base=rules.parse(raw);
 if(!base)return '증량 비교 보류 · 낱개 규격 또는 가격 확인 필요';
 if(expected&&(expected.product!==base.group||expected.id!==base.item||expected.vendor!==base.vendor))return '증량 비교 보류 · 원래 옵션 확인 필요';
 if(expected&&expected.quantity!==1)return '증량 비교 보류 · 여러 묶음의 행사 적용 한도 확인 필요';
 const candidates=rules.shortlist(raw);
 if(!candidates.length)return rules.message(raw,[]);
 const inspected=[],deadline=Date.now()+35000;
 let skipped=0,stage='';
 const failures=new Set();
 const sameProduct=t=>{
  if(!t?.url)return false;
  const u=new URL(t.url);
  return u.origin==='https://www.coupang.com'&&u.pathname.replace(/\/$/,'')==='/vp/products/'+base.group;
 };
 if(!sameProduct(original))return '상품 변경으로 비교 중지';
 async function snapshot(id,units,limit){
  let refreshed=false;
  for(let i=0;i<limit&&Date.now()<deadline;i++){
   await wait(400);
   const t=await tabs.get(id);
   if(t.active)return null;
   if(!t.url||t.url==='about:blank')continue;
   if(!sameProduct(t))return null;
   if(t.status!=='complete')continue;
   const row=await execute(id,readOffers).catch(()=>null);
   const parsed=rules.parse(row);
   if(parsed?.units===units)return row;
   if(units!==base.units&&!refreshed&&i>=12&&parsed?.units===base.units&&new URL(t.url).searchParams.get('itemId')!==base.item){
    refreshed=true;
    await tabs.reload(id);
   }
  }
  return null;
 }
 for(const candidate of candidates){
  if(Date.now()>=deadline){skipped++;failures.add('시간 초과');continue;}
  await guard();
  let temp,verified=false;
  stage='비교 탭 열기';
  try{
   temp=await tabs.create({url:original.url,active:false,windowId:original.windowId});
   stage='기준 옵션 로딩';
   const source=await snapshot(temp.id,base.units,18);
   if(!source||source.item!==base.item||source.vendor!==base.vendor){skipped++;continue;}
   stage='수량 선택';
   if(!(await execute(temp.id,selectPack,base.group,base.item,base.vendor,candidate.units,candidate.price))){
    skipped++;continue;
   }
   stage='상세 검증';
   const other=await snapshot(temp.id,candidate.units,36);
   if(other&&other.item!==base.item&&other.vendor!==base.vendor){
    inspected.push(other);verified=true;
   }else skipped++;
  }catch{skipped++;}
  finally{
   if(!verified)failures.add(candidate.units+'개 '+stage);
   if(temp){
    const t=await tabs.get(temp.id).catch(()=>null);
    if(t&&!t.active&&(sameProduct(t)||t.pendingUrl===original.url))await tabs.remove(temp.id).catch(()=>{});
   }
  }
 }
 await guard();
 const current=await execute(tabId,readOffers);
 if(JSON.stringify(rules.parse(current))!==JSON.stringify(base))return '원래 상품 또는 가격이 변경되어 비교를 중지했습니다.';
 const note='상세 확인 불가 '+skipped+'건 · '+[...failures].join(', ');
 if(skipped&&!inspected.length)return '증량 비교 보류 · '+note+' · 원래 옵션 유지';
 return rules.message(current,inspected)+(skipped?'\n'+note:'');
}
if(typeof module!=='undefined')module.exports={scanPacks};
