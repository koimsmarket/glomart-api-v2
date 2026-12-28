'use strict';
function productSpec(mall,item){
 const ids=[item.pi_ii_vi,item.source_uid].filter(Boolean).map(x=>String(x).trim().replace(/^(CPKR|GMKR|CAFE24|ALKR)_/i,''));
 const cp=mall==='CPKR';
 const candidates=[...new Set(ids.filter(x=>(cp?/^\d+_\d+_\d+$/:/^\d{5,}$/).test(x)))];
 const quantity=Number(item.quantity);
 if(!['CPKR','ALKR'].includes(mall)||candidates.length!==1||!Number.isSafeInteger(quantity)||quantity<1||quantity>9999)
  throw Error('상품 식별값 또는 수량이 불확실합니다. 본사에 확인하세요.');
 const [product,originalId,vendor]=candidates[0].split('_');
 let id=originalId,entryOnly=false;
 let url=cp?'https://www.coupang.com/vp/products/'+product+'?itemId='+id+'&vendorItemId='+vendor:'https://ko.aliexpress.com/item/'+product+'.html';
 if(cp && String(item.product_url||'').trim()){
  const raw=String(item.product_url).trim();
  const invalid=()=>{throw Error('주문서 링크의 상품 또는 판매 옵션이 다릅니다. 발주를 중단했습니다.');};
  let u;
  try{u=new URL(raw);}catch{invalid();}
  if(u.origin!=='https://www.coupang.com'||u.username||u.password||u.pathname.replace(/\/$/,'')!=='/vp/products/'+product||/[\x00-\x1f\\]/.test(raw))invalid();
  const items=u.searchParams.getAll('itemId'),vendors=u.searchParams.getAll('vendorItemId');
  entryOnly=item.entry_only===true && items.length===1 && vendors.length===1 &&
    /^\d+$/.test(items[0]) && /^\d+$/.test(vendors[0]) && vendors[0]!==vendor;
  if(!entryOnly){
   if(items.length>1||vendors.length>1||(vendors.length&&vendors[0]!==vendor))invalid();
   if(items.length){
    if(!/^\d+$/.test(items[0])||(items[0]!==originalId&&vendors[0]!==vendor))invalid();
    id=items[0];
   }
  }
  url=raw;
 }
 return {url,product,id,vendor,entryOnly,mall,quantity,option:String(item.option_value||'').trim(),optionName:String(item.option_name||'').trim()};
}
// Runs in the isolated world of one top-level tab. No form submission or purchasing.
async function prepare(spec){
 const cp=spec.mall==='CPKR',u=new URL(location.href);
 const delay=ms=>new Promise(r=>setTimeout(r,ms));
 const stop=m=>{throw Error(m);};
 const visible=e=>e.getClientRects().length && getComputedStyle(e).visibility!=='hidden'&&!e.disabled;
 const all=(s,root=document)=>Array.from(root.querySelectorAll(s)).filter(visible);
 const one=(s,r)=>{const a=all(s,r);if(a.length>1)stop('입력 대상이 여러 개입니다. 직접 확인하세요.');return a[0];};
 const clean=v=>String(v||'').trim().replace(/\s+/g,' ').toLowerCase();
 async function wait(fn){
  for(let i=0;i<30;i++){const val=fn();if(val)return val;await delay(200);}
  stop('대상을 찾지 못했습니다. 로그인, 품절, 화면 구성을 확인하세요.');
 }
 function fill(el,value){
  if(!el||el.readOnly||!visible(el)||!['tel','text','number','search','textarea'].includes(el.type))stop('입력할 수 없는 항목입니다.');
  const proto=el.tagName==='TEXTAREA'?HTMLTextAreaElement.prototype:HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(proto,'value').set.call(el,String(value));
  for(const type of ['input','change'])el.dispatchEvent(new Event(type,{bubbles:true}));
 }
 try{
  const editing=cp&&spec.delivery&&/^[0-9]+$/.test(spec.slotId)&&u.origin==='https://id.coupang.com'&&u.pathname==='/addressbook/'+spec.slotId+'/edit'&&!u.searchParams.get('addressSnapshotId');
  if(spec.slotId&&!editing)stop('전용 배송지 번호 불일치');
  const newAddress=editing||cp&&spec.delivery&&u.origin==='https://id.coupang.com'&&u.pathname==='/addressbook/new'&&!u.searchParams.get('addressSnapshotId')&&!u.searchParams.get('addressId');
  if(!newAddress&&(u.protocol!=='https:'||u.port||!(cp?['www.coupang.com','order.coupang.com','mc.coupang.com']:['www.aliexpress.com','ko.aliexpress.com','trade.aliexpress.com']).includes(u.hostname)))stop('공급처가 일치하지 않습니다.');
  if(!spec.delivery){
   const matches=()=>cp ? location.hostname==='www.coupang.com' && location.pathname.replace(/\/$/,'')==='/vp/products/'+spec.product && new URL(location.href).searchParams.getAll('itemId').join(',')===spec.id && new URL(location.href).searchParams.getAll('vendorItemId').join(',')===spec.vendor :
    location.pathname==='/item/'+spec.product+'.html';
   if(cp&&document.body?.innerText?.includes('요청하신 페이지의 사용권한이 없습니다'))stop('쿠팡에서 주문서 링크의 접근을 제한했습니다. 상품을 직접 확인하세요.');
   if(cp && spec.entryOnly && !matches()){
    // Only follow a supplier link explicitly identifying the ordered option.
    if(u.origin!=='https://www.coupang.com'||u.pathname.replace(/\/$/,'')!=='/vp/products/'+spec.product)stop('주문한 상품과 다른 페이지입니다.');
    const options=all('a[href]').filter(el=>{
     try{
      const v=new URL(el.href);
      return v.origin===u.origin && !v.username && !v.password && v.pathname.replace(/\/$/,'')==='/vp/products/'+spec.product &&
       v.searchParams.getAll('itemId').join(',')===spec.id && v.searchParams.getAll('vendorItemId').join(',')===spec.vendor;
     }catch{return false;}
    });
    if(options.length===1)return {ok:false,optionUrl:options[0].href};
    stop('주문 옵션을 확인할 수 없어 중단했습니다. 주문 옵션 '+(spec.option||spec.vendor));
   }
   if(!matches())stop('원래 상품과 다른 페이지입니다.');
   const selector='input[name="quantity"],input.prod-quantity__input,input[class*="quantity"],[class*="quantity"] input,[class*="number-picker"] input';
   await wait(()=>one(selector));
   if(!cp){
    const groups=all('[class*="sku-item--wrap"],[data-pl="sku-property"]');
    if(!groups.length&&(spec.option||spec.optionName))stop('옵션을 확인할 수 없습니다.');
    const opts=spec.option.split(/\s*[,|/]\s*/).filter(Boolean);
    if(groups.length!==opts.length)stop('알리 옵션 수가 일치하지 않습니다. 직접 확인하세요.');
    for(let i=0;i<opts.length;i++){
     const group=all('[class*="sku-item--wrap"],[data-pl="sku-property"]')[i];
     if(!group)stop('옵션 변경으로 중지했습니다.');
     const found=all('[data-sku-id],[data-sku-col],[data-sku-attr]',group).filter(e=>clean(e.title||e.querySelector('img')?.alt||e.innerText)===clean(opts[i]));
     const el=found[0];
     if(found.length!==1||!['DIV','SPAN','LI'].includes(el.tagName)||el.closest('a,button')||el.getAttribute('aria-disabled')==='true'||/disabled|soldout/i.test(el.className))stop('정확히 일치하는 옵션이 없습니다.');
     const selected=e=>e.getAttribute('aria-selected')==='true'||/(?:^|[\s_-])(active|selected)(?:$|[\s_-])/i.test(e.className);
     if(!selected(el))el.click();
     await delay(450);
     if(!el.isConnected||!selected(el))stop('옵션 선택 결과를 직접 확인하세요.');
    }
   }
   const qty=one(selector);
   if(!matches()||!qty)stop('상품이 변경되었습니다.');
   const unchanged=Number(qty.value)===spec.quantity;
   if(!unchanged)fill(qty,spec.quantity);
   if(!cp||!unchanged)await delay(550);
   if(!matches()||Number(one(selector)?.value)!==spec.quantity)stop('수량이 맞지 않습니다. 직접 확인하세요.');
   return {ok:true,message:'상품과 수량을 준비했습니다. 옵션과 가격을 대조한 뒤 주문서로 이동하세요.'};
  }
  if(!/\/(?:addressbook|address|checkout|order|orders|purchases|confirmOrder|p\/trade|transaction)(?:[/.]|$)/i.test(u.pathname))stop('주문서 또는 새 배송지 화면에서 실행하세요.');
  const d=spec.delivery;
  const name=one(cp?'#addressBookRecipient,#addressbookRecipient,input[name="recipientName"]':'input[name="contactPerson"],input[name="contactName"],input[name="fullName"]');
  const form=name?.closest('form,[role="dialog"]')||(newAddress&&document.body);
  if(newAddress&&!editing&&(!name||!(document.body.innerText.includes('배송지 추가')||document.title.trim()==='쿠팡! | 배송지 추가')||name.value||!location.href.startsWith('https://id.coupang.com/addressbook/new')))stop('비어 있는 배송지 추가 화면을 확인하세요.');
  if(!form||!editing&&form.querySelector('input[name="addressId"][value]:not([value=""])'))stop('새 배송지 양식만 지원합니다.');
  const phone=one(cp?'#addressBookCellphone,#addressbookCellphone,input[name="recipientCellphone"]':'input[name="mobileNo"],input[name="mobile"],input[name="phone"]',form);
  const detail=one(cp?'#addressBookAddressDetail,#addressbookAddressDetail,input[name="addressDetail"]':'input[name="address2"],input[name="addressDetail"]',form);
  const road=one('input[name="address1"],input[name="address"],input[name="roadAddress"],#addressBookAddress',form);
  const zip=one('input[name="zip"],input[name="zipCode"],input[name="zipcode"],#addressBookZipcode',form);
  const same=(a,b)=>clean(a).replace(/[\s-]/g,'')===clean(b).replace(/[\s-]/g,'');
  if(!d.receiver_name||!d.phone||!d.receiver_address1||!/^\d{5}$/.test(d.receiver_zipcode))stop('수령인 또는 주소가 불완전합니다.');
  const checkDefault=()=>{
   if(!newAddress)return;
   const boxes=Array.from(document.querySelectorAll('input[type="checkbox"],[role="checkbox"]'));
   if(!boxes.length||!document.body.innerText.replace(/\s/g,'').includes('기본배송지')||
      boxes.some(b=>b.checked||b.indeterminate||b.getAttribute('aria-checked')==='true'))stop('기본 배송지 미선택 확인 필요');
  };
  if(newAddress&&!editing&&([name,phone,detail,road,zip].some(el=>el?.value)||clean(form.innerText).includes(clean(d.receiver_address1))))stop('빈 새 배송지 양식 필요');
  checkDefault();
  if(editing){
   if(!name||!phone||!detail||document.title.trim()!=='쿠팡! | 배송지 수정'||!name.value||!phone.value)stop('전용 배송지 수정 양식 확인 필요');
   const req=document.querySelector('[aria-label="배송 요청사항"]');
   if(req&&clean(req.innerText)!=='문 앞')stop('이전 배송 요청사항 확인 필요');
   for(const el of [name,phone,detail])fill(el,'');
   await delay(300);
   if([name,phone,detail].some(el=>el.value||!el.isConnected))stop('이전 정보 초기화 실패');
  }
  const pairs=[[name,d.receiver_name],[phone,d.phone],[detail,d.receiver_address2||'']];
  if(road&&!road.readOnly&&zip&&!zip.readOnly)pairs.push([road,d.receiver_address1],[zip,d.receiver_zipcode]);
  else{
   const addressText=()=>[form.innerText,road?.value,zip?.value].join(' ');
   if(newAddress&&(!clean(addressText()).includes(clean(d.receiver_address1))||editing&&!addressText().includes(d.receiver_zipcode))){
    const pickButton=(label,root=document)=>{
     const buttons=all('button,[role="button"]',root).filter(b=>[b.innerText,b.getAttribute('aria-label'),b.title,b.textContent].some(v=>clean(v)===clean(label))&&(!(b.type==='submit'&&b.form)||(root!==document&&label==='검색'&&root.location.pathname==='/zipcode/roadname')));
     return buttons.length===1?buttons[0]:null;
    };
    const trigger=pickButton('우편번호 찾기')||(editing&&one('button[aria-label="우편번호 찾기"]'));
    if(!trigger)stop('우편번호 찾기 버튼을 확인하세요.');
    if([name,phone,detail].some(e=>e?.value))stop('기존 주소를 덮어쓸 수 없습니다.');
    const zipDoc=()=>all('iframe').map(f=>f.contentDocument).find(doc=>doc?.location.origin===location.origin&&doc.location.pathname==='/zipcode/roadname');
    if(!zipDoc())trigger.click();
    const root=await wait(zipDoc).catch(()=>stop('주소 찾기 창 확인 필요'));
    const query=await wait(()=>one('input[placeholder*="도로명"],input[aria-label*="도로명"],input[title*="도로명"],input[type="search"],input[type="text"],input:not([type])',root)).catch(()=>stop('도로명 입력칸 확인 필요'));
    fill(query,d.receiver_address1);
    await delay(300);
    const search=pickButton('검색',root)||one('input[type="submit"][value="검색"],a[aria-label="검색"]',root);
    if(!search)stop('주소 검색 버튼을 확인하세요.');
    search.click();
    const pick=await wait(()=>pickButton('도로명 '+d.receiver_address1,root)).catch(()=>stop('도로명 선택 확인 필요'));
    if(!pick.parentElement.innerText.includes('['+d.receiver_zipcode+']'))stop('우편번호 확인 필요');
    pick.click();
    await wait(()=>clean(addressText()).includes(clean(d.receiver_address1)));
    pairs[2][0]=one('#addressbookAddressDetail',form);
   }
   const trigger=cp&&one('a.addressBookZipcodeTrigger',form);
   if(trigger&&!clean(addressText()).includes(clean(d.receiver_address1))){
    if([name,phone,detail,road,zip].some(e=>e?.value))stop('새 배송지 정보가 비어 있어야 합니다.');
    trigger.click();
    const query=await wait(()=>one('input.zipcode__keyword-input,input[name="searchKey"]'));
    fill(query,d.receiver_address1);
    const search=one('button.zipcodeSearchTrigger,button.zipcode__button--search');
    if(!search||clean(search.innerText)!=='검색')stop('도로명 검색 버튼을 확인하세요.');
    search.click();
    const results=await wait(()=>{
     const rows=all('[data-result],[data-result-item-road]');
     return rows.length?rows:null;
    });
    const exact=results.filter(e=>{
     try{
      const row=JSON.parse(e.getAttribute('data-result')||e.getAttribute('data-result-item-road'));
      return String(row.zipcode)===String(d.receiver_zipcode)&&clean(row.roadAddress||row.road_address)===clean(d.receiver_address1);
     }catch{return false;}
    });
    if(exact.length!==1)stop('도로명과 우편번호가 일치하는 주소를 직접 선택하세요.');
    const pick=exact[0].matches('._zipcodeResultSendTrigger')?exact[0]:one('._zipcodeResultSendTrigger',exact[0]);
    if(!pick||pick.type==='submit')stop('도로명 주소를 직접 선택하세요.');
    pick.click();
    await wait(()=>clean(addressText()).includes(clean(d.receiver_address1)));
   }
   const text=addressText();
   if(!text.includes(d.receiver_zipcode)||!clean(text).includes(clean(d.receiver_address1)))stop('우편번호 찾기에서 해당 도로명과 우편번호를 선택한 뒤 다시 실행하세요.');
  }
  for(const [el,value] of pairs)if((!el&&value)||(el?.value&&!same(el.value,value))||(el&&value&&el.readOnly))stop('비어 있는 새 배송지 양식을 확인하세요. 다른 주소는 덮어쓰지 않습니다.');
  for(const [el,value] of pairs)if(value&&!el.value)fill(el,value);
  await delay(400);
  checkDefault();
  if(editing&&(!clean(form.innerText).includes(clean(d.receiver_address1))||!form.innerText.includes(d.receiver_zipcode)||(!d.receiver_address2&&detail.value)))stop('수정 주소 검증 실패');
  if(pairs.some(([el,v])=>v&&(!el.isConnected||!same(el.value,v))))stop('입력 결과가 일치하지 않습니다. 저장하지 말고 확인하세요.');
  return {ok:true,message:'입력 완료. 연락처, 국가, 주소, 배송 요청을 대조하세요. 저장과 결제는 직접 진행하세요.'};
 }catch(e){return {ok:false,message:e.message};}
}
if(typeof module!=='undefined')module.exports={productSpec,prepare};
