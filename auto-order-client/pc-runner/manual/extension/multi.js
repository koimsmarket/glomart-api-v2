'use strict';
// Multi-line checkout preparation only. Never submit payment or touch a different checkout.
function multiSpecs(order){
 if(!order||order.mall_code!=='CPKR'||order.mall_order_no||!['PENDING','ACTIVE'].includes(order.stage)||
    !Array.isArray(order.products)||order.products.length<2||!Number.isSafeInteger(+order.total_payment_price)||+order.total_payment_price<1)throw Error('주문 상태');
 const lines=order.products.map(row=>{
  if(row.mall!=='CPKR'||!row.name||!/^(CPKR_)?\d{5,}_\d{5,}_\d{5,}$/.test(row.pi_ii_vi))throw Error('상품 식별번호');
  if(!['order','recovered','fallback'].includes(row.link_source)||(!row.product_url)!==(row.link_source==='fallback'))throw Error('원본 링크 조회 필요');
  const spec=productSpec('CPKR',{...row,option_value:row.option});
  const link=new URL(spec.url);
  if(link.searchParams.getAll('itemId').length!==1||link.searchParams.getAll('vendorItemId').length!==1)throw Error('상품 링크 식별값 확인');
  return {...spec,name:row.name,pi_ii_vi:row.pi_ii_vi};
 });
 if(new Set(lines.map(l=>l.vendor)).size!==lines.length)throw Error('중복 판매 옵션');
 return lines;
}
async function multiCartPage(action,lines,limit){
 if(location.origin!=='https://cart.coupang.com'||location.pathname!=='/cartView.pang')return {error:'장바구니 주소'};
 const m=window.CPKR_CART,read=()=>m.snapshot(),clean=s=>s.replace(/\s/g,'');
 const visible=e=>e.getClientRects().length&&!e.disabled;
 const text=clean(document.body.innerText);
 const rows=read(),empty=!rows.length&&/장바구니에담은상품이없|장바구니에담긴상품이없|장바구니가비어|장바구니에상품이없/.test(text);
 const valid=rows.every(r=>r.pid&&r.vid&&r.row_id)&&rows.length===new Set(rows.map(r=>r.vid)).size;
 if(!valid||(!rows.length&&!empty))return {error:'장바구니 로딩 또는 상품 식별'};
 if(action==='scan')return {rows,empty};
 // A cart link can point at a different catalog grouping. Require exact seller SKU,
 // full option tokens and a matching brand/name before reconciling that grouping.
 const aligned=rows.map(r=>{
  const l=lines.find(l=>l.vendor===r.vid);
  if(!l||l.product===r.pid)return r;
  const anchor=document.getElementById(r.row_id)?.querySelector('a[href*="/vp/products/"]');
  const norm=x=>clean(x).toLowerCase();
  const [title,options]=norm(anchor?.innerText||'').split(/옵션[:：]/);
  const tokens=s=>s.split(/[,×]/).filter(Boolean).sort().join('|');
  const names=l.name.split(/[\s,]+/).map(norm).filter(s=>s.length>=2&&!/^\d/.test(s));
  if(!options||!l.option||tokens(options)!==tokens(norm(l.option))||!names.some(n=>title.includes(n)))return r;
  return {...r,pid:l.product};
 });
 if(!lines.length||rows.length!==lines.length||!m.compare(lines,aligned).ok)return {error:'주문 '+lines.map(l=>l.product+'/'+l.vendor+'×'+l.quantity).join(',')+' 담김 '+rows.map(r=>r.pid+'/'+r.vid+'×'+r.quantity).join(',')};
 if(action==='clear'){
  if(document.querySelectorAll('input.cart-quantity-input').length!==rows.length||!text.includes('장바구니('+rows.length+')'))return {error:'전체 담긴 수량 확인'};
  await m.clearAll(window);
  return {empty:!read().length};
 }
 if(action!=='checkout')return {ok:true};
 for(const r of rows){
  const el=document.getElementById(r.row_id);
  if(!el?.querySelector('input[type=checkbox]:checked')||Number(el.querySelector('input.cart-quantity-input')?.value)!==r.quantity)return {error:'선택 또는 수량 대조'};
 }
 const targets=[...document.querySelectorAll('#btnPay,a.goPayment')].filter(visible);
 if(targets.length!==1||!/^(총\d+개상품)?구매하기$/.test(clean(targets[0].innerText)))return {error:'구매하기 버튼'};
 const price=clean(document.getElementById('finalOrderPrice')?.innerText||'');
 const total=/^[\d,]+원$/.test(price)?Number(price.replace(/[,원]/g,'')):0;
 if(!Number.isSafeInteger(total)||total<=0||total>limit)return {error:total>limit?'주문 금액 초과':'총액 확인'};
 targets[0].click();
 return {total};
}
async function multiAdd(line){
 const u=new URL(location.href);
 if(u.origin!=='https://www.coupang.com'||u.pathname!=='/vp/products/'+line.product||
  u.searchParams.get('vendorItemId')!==line.vendor||u.searchParams.get('itemId')!==line.id)return {error:'선택 옵션 불일치'};
 const buttons=[...document.querySelectorAll('button,a')].filter(e=>e.getClientRects().length&&!e.disabled&&e.innerText.replace(/\s/g,'')==='장바구니담기');
 const inputs=[...document.querySelectorAll('input[name="quantity"],input.prod-quantity__input,input[class*="quantity"],[class*="quantity"] input,[class*="number-picker"] input')].filter(e=>e.getClientRects().length);
 if(buttons.length!==1||inputs.length!==1||Number(inputs[0].value)!==line.quantity||buttons[0].form)return {error:'담기 버튼 또는 상품 수량 '+buttons.length+'/'+inputs.length};
 await window.CPKR_PRODUCT.addToCart({mode:'MULTI',_target:buttons[0],quantity:line.quantity},window);
 return {ok:true};
}
function multiRegular(total){
 if(location.origin!=='https://cart.coupang.com'||location.pathname!=='/cartView.pang')return {};
 const clean=e=>e?.innerText?.replace(/\s/g,'')||'';
 const price=total.toLocaleString('ko-KR')+'원';
 if(clean(document.getElementById('finalOrderPrice'))!==price)return {};
 const nodes=[...document.querySelectorAll('button,a,span,div,strong')].filter(e=>e.getClientRects().length&&clean(e)==='바로구매'&&![...e.children].some(c=>clean(c)==='바로구매'));
 if(nodes.length!==1)return {};
 const btn=nodes[0];
 let row=btn;
 for(let i=0;row&&i<7;i++,row=row.parentElement){
  if(clean(row)==='와우할인없이구매'+price+'바로구매'&&clean(document.body).includes('와우쿠폰할인적용')&&
    clean(document.body).includes('잠깐,와우로더할인받을수있어요')&&!btn.closest('form')){
   btn.click();return {clicked:true};
  }
 }
 return {};
}
function multiStop(){
 if(!['https://checkout.coupang.com','https://order.coupang.com'].includes(location.origin))return {};
 const stop=e=>{e.preventDefault();e.stopImmediatePropagation()};
 window.addEventListener('submit',stop,true);
 window.addEventListener('click',e=>{if(/결제하기|주문완료/.test(e.target.closest('button,a,[role=button]')?.innerText||''))stop(e)},true);
 const box=document.createElement('div');box.style.cssText='background:#fff3ce;padding:12px;text-align:center;font-weight:bold';
 box.textContent='다품목 주문서 검증 · 결제 금지';document.body.prepend(box);
 return {ok:true};
}
// The cart can reload while the order button opens the checkout. Never re-click it.
async function multiReady(id,cart,allowCheckout){
 const allowed=url=>url===cart||(allowCheckout&&/^https:\/\/(?:checkout|order)\.coupang\.com\//.test(url));
 for(let i=0;i<20;i++){
  const t=await chrome.tabs.get(id);
  if(t.active||t.pinned)throw Error('작업 탭 활성화 또는 고정');
  if((await chrome.storage.session.get('dispatch-work:CPKR'))['dispatch-work:CPKR']?.id!==id)throw Error('작업 탭 연결 변경');
  if(!allowed(t.url)||(t.pendingUrl&&!allowed(t.pendingUrl)))throw Error('작업 탭 주소 변경');
  if(!t.pendingUrl&&t.status==='complete')return t.url;
  await delay(250);
 }
 throw Error('장바구니 화면 전환 지연');
}
function multiPayment(payment,p){
 const money=payment?.preferred==='MONEY',card=payment?.preferred==='CARD';
 if(!money&&!card||String(money?payment.money_profile:payment.card_profile)!==String(p.id)||
   card&&(!payment.issuer||payment.issuer==='기타'||!/^\d{4}$/.test(payment.last4)))throw Error('샵 기본 결제수단과 구매 계정 확인 필요');
 return payment;
}
async function multiCheckout(center,id,p,order,lines,url,cost,owned){
 const api=(action,b={})=>inject(center,request,action,b);
 const amount=Number(order.total_payment_price),orderNo=order.order_no;
 const identities=lines.map(({pi_ii_vi,quantity})=>({pi_ii_vi,quantity}));
 const snapshot=async()=>{
  await owned();
  if((await chrome.tabs.get(id)).url!==url||!await remembered(p))throw Error('주문서 또는 계정 변경');
  const v=await api('view'),j=v.job,shop=v.shop;
  if(!v.shopRunner||v.id!==order.operator_id||shop!==order.assigned_shop||profileKey(v.profile)!==profileKey(p)||
   j?.state!=='CHECKING'||j.vendor_no )throw Error('배정 확인');
  const payment=multiPayment(v.payment,p);
  let data;
  if(order.stage==='PENDING'){
   data=await api('prepareNext',{profile:p.id,current:j.id,login:p.login,order:orderNo,amount,multiPreview:true,lines:identities});
   if(!data?.revision||!Number.isInteger(data.margin)||cost*10000>amount*(10000-data.margin))throw Error('다품목 배송지 권한 또는 마진 확인');
  }else{
   if(j.order_no!==orderNo||Number(v.saleAmount)!==amount||v.automation?.held)throw Error('발주 작업 변경');
   data={delivery:v.delivery};
  }
  const registered=payment.preferred==='MONEY'?(await api('certificateStatus',{shop,showRegistration:true}))?.certificate:null;
  if(payment.preferred==='MONEY'&&!businessId(registered?.registration)||!data.delivery?.receiver_name||!data.delivery.phone||!data.delivery.receiver_address1)
   throw Error('사업자등록번호 또는 배송정보 확인');
  return {current:j.id,shop,payment,registered,data};
 };
 const before=await snapshot();
 const fresh=async()=>{if(JSON.stringify(await snapshot())!==JSON.stringify(before))throw Error('배송·증빙 변경')};
 const first={job:{order_no:orderNo,id:'preview-'+orderNo},items:identities,delivery:before.data.delivery,
  registered:before.registered,shop:before.shop,preview:true,pairPreview:true,moneyReview:before.payment.preferred==='MONEY',
  cardReview:before.payment.preferred==='CARD'?before.payment:null,
  cart:{url,lines:lines.map(({vendor,quantity})=>({vendor,quantity}))}};
 const result=await finishDirect(center,id,p,first,amount,fresh,true,cost);
 if(result?.ready!==true)throw Error('배송 요청사항 또는 증빙 확인 필요');
 return before.payment.preferred==='MONEY'?'쿠페이머니·지출증빙 신청':'법인카드 일시불';
}
async function multiRun(center,p,order,guard,progress,clearTest=false){
 const lines=multiSpecs(order),key='multi-cart:'+profileKey(p),cart='https://cart.coupang.com/cartView.pang';
 const must=(ok,msg)=>{if(!ok)throw Error(msg)};
 let phase='계정 대조',id,checkoutUrl=null;
 const step=async s=>{phase=s;await progress(s)};
 const run=async(func,...args)=>inject(id,func,...args);
 const owned=async()=>{
  let t=await chrome.tabs.get(id);
  // Adding a cross-origin address picker temporarily marks the tab as loading.
  for(let i=0;checkoutUrl&&i<32&&t.status==='loading'&&t.url===checkoutUrl&&t.active&&!t.pendingUrl&&!t.pinned;i++){
   await delay(250);
   t=await chrome.tabs.get(id);
  }
  must((checkoutUrl?t.active&&t.url===checkoutUrl:!t.active)&&!t.pinned&&!t.pendingUrl&&t.status==='complete'&&(await chrome.storage.session.get('dispatch-work:CPKR'))['dispatch-work:CPKR']?.id===id,'작업 탭 변경');
  await guard();
 };
 const go=async url=>{
  await owned();
  must(await remembered(p)&&!(await chrome.tabs.query({url:'https://checkout.coupang.com/*'})).length,'계정 또는 기존 주문서');
  const before=new URL((await chrome.tabs.get(id)).url);
  must(['www.coupang.com','mc.coupang.com','cart.coupang.com'].includes(before.hostname),'작업 탭 이탈');
  await chrome.tabs.update(id,{url});await loaded(id);await owned();
 };
 const lib=file=>chrome.scripting.executeScript({target:{tabId:id},files:[file]});
 const scan=async()=>{
  await go(cart);await lib('CPKR_CART.js');
  for(let i=0;i<15;i++){
   await delay(400);const x=await run(multiCartPage,'scan',[],0);
   if(!x.error)return x;
  }
  throw Error('장바구니 판독');
 };
 try{
  await guard();
  multiPayment((await inject(center,request,'view',{})).payment,p);
  const history='https://mc.coupang.com/ssr/desktop/order/list';
  id=(await orderTab(p,history)).id;await loaded(id);await owned();
  if(!await remembered(p)){
   const {vendors}=await inject(center,request,'cardJobs',{});
   const vendor=vendors.find(x=>/^[1-9]\d{8,24}$/.test(x));
   must(vendor,'기존 발주 계정 대조');
   const listed=await run(v=>{
    if(location.href!=='https://mc.coupang.com/ssr/desktop/order/list'||!document.body.innerText.includes('로그아웃'))return {};
    return {ok:[...document.querySelectorAll('a[href]')].some(a=>a.getClientRects().length&&a.innerText.includes('주문 상세보기')&&a.href==='https://mc.coupang.com/ssr/desktop/order/'+v)};
   },vendor);
   if(!listed.ok){
   await chrome.tabs.update(id,{url:history.slice(0,-4)+vendor});await loaded(id);
   if((await chrome.tabs.get(id)).title==='Access Denied')throw Error('쿠팡 주문상세 접근 거부');
   let match=false;
   for(let n=0;n<12;n++){if((await run(historyMatch,vendor)).matched){match=true;break}await delay(350)}
   must(match,'구매 계정 대조 실패');await owned();
   await chrome.tabs.update(id,{url:history});await loaded(id);await owned();
   }
   await accountState(p,'matched');
  }
  await step('구매내역 중복 확인');
  let checked=false;
  for(let i=0;i<18;i++){
   const r=await run(ls=>{
    if(location.href!=='https://mc.coupang.com/ssr/desktop/order/list'||!document.body.innerText.includes('주문 상세보기'))return {};
    const rows=[...document.querySelectorAll('table')].filter(t=>t.getClientRects().length&&t.querySelector('a[href*="vendorItemId="]'));
    if(!rows.length)return {};
    const clean=x=>x.replace(/\s/g,'').toLowerCase();
    return {ok:rows.every(t=>ls.every(l=>![...t.querySelectorAll('a[href]')].some(a=>new URL(a.href).searchParams.get('vendorItemId')===l.vendor)&&
      !(clean(t.innerText).includes(clean(l.name).split(',')[0])&&clean(t.innerText).includes(clean(l.option||l.vendor).split('×')[0]))))};
   },lines);
   if(r.ok===false)throw Error('구매내역 중복 의심');
   if(r.ok){checked=true;break}await delay(350);
  }
  must(checked,'구매내역 확인 필요');
  await step('장바구니 확인');
  const start=await scan();
  let done=[];
  if(!start.empty){
   const prev=(await chrome.storage.local.get(key))[key];
   must(prev?.order===order.order_no&&prev.lines.length>=start.rows.length&&start.rows.length<=lines.length,'기존 '+start.rows.length+'개 삭제 확인 필요');
   const verified=await run(multiCartPage,'verify',lines.slice(0,start.rows.length),0);
   must(verified.ok,verified.error);
   if(!clearTest)done=lines.slice(0,start.rows.length);
   else{
    await owned();await step('이전 시험 장바구니 비우기');
    must((await run(multiCartPage,'clear',prev.lines.slice(0,start.rows.length),0)).empty&&(await scan()).empty,'비우기 확인');
   }
  }
  for(const l of lines.slice(done.length)){
   await step('장바구니 대조 · '+(done.length+1)+'/'+lines.length+' '+l.name.slice(0,14)+' 준비');
   await go(l.url);
   must(await accountState(p,await run(coupangSession,p.login))==='matched','로그인 확인');
   let prep=await run(prepare,l);
   if(l.entryOnly&&prep.optionUrl){
    const exact=productSpec('CPKR',{pi_ii_vi:l.pi_ii_vi,quantity:l.quantity,product_url:prep.optionUrl});
    const opt=new URL(exact.url);
    must(opt.searchParams.get('vendorItemId')===l.vendor&&opt.searchParams.get('itemId')===l.id,'주문 옵션 링크 확인');
    await go(exact.url);
    must(await accountState(p,await run(coupangSession,p.login))==='matched','로그인 확인');
    prep=await run(prepare,{...l,entryOnly:false});
   }
   must(prep.ok,prep.message||'옵션 확인');
   await owned();await lib('CPKR_PRODUCT.js');
   const next=[...done,l].map(({pi_ii_vi,quantity,product,vendor,option,name})=>({pi_ii_vi,quantity,product,vendor,option,name}));
   await chrome.storage.local.set({[key]:{order:order.order_no,lines:next}});
   const added=await run(multiAdd,l);must(added.ok,added.error);
   await step(next.length+'/'+lines.length+' 담기 대조');
   const snap=await scan();
   const match=await run(multiCartPage,'verify',next,0);
   must(match.ok,match.error||'담기 미확인 '+snap.rows.length);
   done=next;
  }
  await step(lines.length+'품목 대조 완료 · 일괄 주문서 이동');
  await guard();
  await multiReady(id,cart,false);
  const result=await run(multiCartPage,'checkout',lines,+order.total_payment_price);
  must(result.total,result.error);
  let regular=false;
  for(let i=0;i<50;i++){
   await delay(400);
   const url=await multiReady(id,cart,true);
   if(!regular&&url===cart){
    await guard();
    if(await multiReady(id,cart,true)!==cart)continue;
    regular=!!(await run(multiRegular,result.total).catch(()=>({}))).clicked;
   }
   if(url!==cart){
    await guard();
    must(await multiReady(id,cart,true)===url,'주문서 이동 확인');
    must((await run(multiStop)).ok,'주문서 보호');
    await step(lines.length+'품목 · 배송지·지정 결제수단 검증 중 · 결제 금지');
    checkoutUrl=url;
    await chrome.tabs.update(id,{active:true});
    await delay(500);
    await owned();
    const funding=await multiCheckout(center,id,p,order,lines,url,result.total,owned);

    await step(lines.length+'품목 · 배송지·문 앞·공동현관·'+funding+' 선택 확인 · 결제 금지');return;
   }
  }
  throw Error('주문서 미확인');
 }catch(e){await progress(phase+' · 중지 · '+String(e.message).slice(0,160));throw e}
}
