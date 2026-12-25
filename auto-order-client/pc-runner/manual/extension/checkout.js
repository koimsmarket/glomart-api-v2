'use strict';
// Only known navigation controls. Never save an address, submit a form or press a payment control.
function checkoutStep(spec,step,login,confirmed=false){
 const u=new URL(location.href),cp=spec.mall==='CPKR';
 const many=selector=>Array.from(document.querySelectorAll(selector)).filter(e=>e.getClientRects().length&&!e.disabled&&getComputedStyle(e).visibility!=='hidden');
 if(step==='inspect'){
  const buttons=many('button,a').filter(e=>/^바로\s*구매(?:\s*무료배송)?$/.test(e.innerText.trim()));
  if(buttons.length!==1)return {note:'바로구매 표시 '+buttons.length+'개'};
  const b=buttons[0];
  return {note:['바로구매',b.tagName,b.type||'유형 없음',b.hasAttribute('type')?'명시':'기본',b.form||b.closest('form')?'양식 연결':'양식 없음',
   b.getAttribute('aria-disabled')==='true'?'비활성':'활성',many('a[href^="https://login.coupang.com/login/logout.pang"]').length?'로그인 표시':'로그인 링크 미확인'].join(' · ')};
 }
 const only=selector=>{const list=many(selector);return list.length===1?list[0]:null;};
 const navigationButton=el=>el.tagName==='BUTTON'&&!el.form&&!el.closest('form')&&!el.hasAttribute?.('form')&&
   (el.type==='button'||(cp&&step==='open'&&el.type==='submit'&&el.hasAttribute?.('type')===false&&
    /^바로\s*구매$/.test(el.innerText.trim())&&many('button').filter(e=>/^바로\s*구매$/.test(e.innerText.trim())).length===1));
 const button=(selector,pattern)=>{
  const el=only(selector);
  if(!el||!pattern.test(el.innerText.trim())||el.closest('form')||el.getAttribute('aria-disabled')==='true')return {};
  if(el.tagName==='A'){
   const target=new URL(el.href,u);
   if(target.protocol!=='https:'||target.hostname!==u.hostname||/pay|submit|confirmPurchase/i.test(target.pathname))return {};
  }else if(!navigationButton(el))return {};
  el.click();return {ok:true};
 };
 if(!login||u.protocol!=='https:'||u.port||!(cp?['www.coupang.com','order.coupang.com','mc.coupang.com']:['www.aliexpress.com','ko.aliexpress.com','trade.aliexpress.com']).includes(u.hostname))return {};
 const users=many('[data-login-id],[data-testid="account-email"],.user-email');
 if(users.length>1||users.some(user=>(user.dataset.loginId||user.innerText).trim().toLowerCase()!==login.toLowerCase()))return {invalidate:true};
 if(!users.length){
  if(!cp||!confirmed)return {};
  if(many('a[href^="https://login.coupang.com/login/login.pang"]').some(a=>a.innerText.trim()==='로그인'))return {invalidate:true};
  if(step==='open'&&!many('a[href^="https://login.coupang.com/login/logout.pang"]').some(a=>a.innerText.trim()==='로그아웃'))return {invalidate:true};
 }
 if(step==='open'){
  if(cp?(u.hostname!=='www.coupang.com'||u.pathname.replace(/\/$/,'')!=='/vp/products/'+spec.product||u.searchParams.getAll('itemId').join(',')!==spec.id||u.searchParams.getAll('vendorItemId').join(',')!==spec.vendor):u.pathname!=='/item/'+spec.product+'.html')return {};
  if(Number(only('input[name="quantity"],input.prod-quantity__input,input[class*="quantity"],[class*="quantity"] input,[class*="number-picker"] input')?.value)!==spec.quantity)return {};
  if(cp&&/원터치\s*결제|바로\s*결제|즉시\s*결제/.test(document.body?.innerText||''))return {};
  const selector=cp?'button.prod-buy-btn,a.prod-buy-btn,[data-button-name="buyNow"]':'button[data-pl="buy-now"],button[class*="buy-now"]';
  if(cp&&!many(selector).length){
   const targets=many('button').filter(e=>/^바로\s*구매(?:\s*무료배송)?$/.test(e.innerText.trim()));
   if(targets.length!==1||!navigationButton(targets[0])||targets[0].closest('form')||targets[0].getAttribute('aria-disabled')==='true')return {};
   targets[0].click();return {ok:true};
  }
  return button(selector,/^(바로\s*구매(?:\s*무료배송)?|Buy now|주문서로 이동)$/i);
 }
 if(!/\/(checkout|order|orders|confirmOrder|p\/trade|transaction)([/.]|$)/i.test(u.pathname))return {};
 const line=only('[data-product-id][data-quantity]');
 if(!line||line.dataset.productId!==spec.product||Number(line.dataset.quantity)!==spec.quantity)return {};
 if(cp?(line.dataset.vendorItemId!==spec.vendor||line.dataset.itemId!==spec.id):spec.option&&line.dataset.option!==spec.option)return {};
 if(step==='quote'){
  const total=only('[data-testid="total-payment-amount"],#totalPaymentAmount,.total-payment-amount');
  const value=total?.innerText.trim();
  if(!/^(?:₩\s*\d[\d,]*|\d[\d,]*\s*원)$/.test(value)||!/^\d+$|^\d{1,3}(,\d{3})+$/.test(value.replace(/[₩원\s]/g,'')))return {};
  const cost=Number(value.replace(/\D/g,''));
  return Number.isSafeInteger(cost)&&cost>0?{cost}:{};
 }
 const form=only('#addressBookRecipient,#addressbookRecipient,input[name="recipientName"],input[name="contactPerson"],input[name="contactName"],input[name="fullName"]');
 if(form)return {ok:true};
 if(step==='address')return button('button[data-testid="add-address"],button.addressbook__button--add,button[data-action="add-address"]',/^(새 배송지 추가|배송지 추가|Add new address)$/i);
 return {};
}
if(typeof module!=='undefined')module.exports=checkoutStep;
