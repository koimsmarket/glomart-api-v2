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
    payment.includes('쿠페이머니충전계좌')&&!/원터치\s*결제/.test(document.body.innerText))return {note:'쿠페이머니 선택됨',already:true};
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
function selectSavedRecipient(d,select){
 if(location.origin!=='https://id.coupang.com'||location.pathname!=='/addressbook/picker'||!d.checkout||new URL(location.href).searchParams.getAll('checkoutId').join(',')!==d.checkout)return {};
 const clean=s=>String(s||'').replace(/[\s,()-]/g,'').replace(/^경기(?!도)/,'경기도');
 const buttons=[...document.querySelectorAll('button,[role=button]')].filter(b=>b.innerText.trim()==='선택'&&b.getClientRects().length&&!b.disabled);
 const candidates=[];
 for(const b of buttons){
  let row=b.parentElement,active=false;
  while(row&&row!==document.body&&buttons.filter(v=>row.contains(v)).length===1){
   const css=getComputedStyle(row);
   const seq=new URL(location.href).searchParams.get('pickSeq');
   if(seq&&[...row.attributes].some(a=>a.value===seq))active=true;
   if([css.boxShadow,css.outlineColor,getComputedStyle(row,'::after').borderColor,getComputedStyle(row,'::before').borderColor].some(color=>{
    const channels=color.match(/rgba?\((\d+),\s*(\d+),\s*(\d+)/);
    return channels&&Number(channels[3])>Number(channels[1])+100;
   }))active=true;
   const rgb=css.borderTopColor.match(/\d+/g)?.map(Number);
   if(row.matches('[aria-selected=true],[aria-current=true]')||parseFloat(css.borderTopWidth)>=1&&rgb&&rgb[2]>rgb[0]+70)active=true;
   const text=clean(row.innerText).replace('경기용인시','경기도용인시');
   const addr=clean(d.receiver_address1)+clean(d.receiver_address2);
   if(text.includes('수정')&&text.includes('문앞')&&text.includes(clean(d.receiver_name)+addr+clean(d.phone)+'문앞')){
    if(!candidates.some(c=>c.b===b))candidates.push({b,active,row});
   }
   row=row.parentElement;
  }
  const match=candidates.find(c=>c.b===b);if(match)match.active=active;
 }
 let candidate=candidates.length===1?candidates[0]:null;
 if(candidates.length===2&&buttons.length===2&&candidates.filter(c=>c.active).length===1)
  candidate=candidates.find(c=>!c.active);
 // Equivalent visible destinations after a save can both be unhighlighted.
 const expected=clean(d.receiver_name)+clean(d.receiver_address1)+clean(d.receiver_address2)+clean(d.phone)+'문앞';
 if(!candidate&&buttons.length===2&&candidates.length===2&&d.receiver_name&&d.receiver_address1&&d.receiver_address2&&
    /^01[0-9]{8,9}$/.test(clean(d.phone))&&candidates.every(c=>!c.active&&clean(c.row.innerText).replace('경기용인시','경기도용인시').replace('수정','').replace('선택','')===expected))
  candidate=candidates[0];
 if(select==='edit'){
  const row=candidate?.row;
  if(!row||clean(row.innerText).replace('경기용인시','경기도용인시').replace('수정','').replace('선택','')!==expected)return {};
  const edits=[...row.querySelectorAll('button')].filter(x=>x.innerText.trim()==='수정'&&x.getClientRects().length&&!x.disabled);
  if(edits.length!==1)return {};
  candidate={b:edits[0]};
 }
 const btn=candidate?.b,form=btn?.form||btn?.closest('form');
 const pickerForm=form&&new URL(form.action||location.href,location.href);
 if(select&&btn&&btn.tagName==='BUTTON'&&!btn.hasAttribute('formaction')&&btn.getAttribute('aria-disabled')!=='true'&&
   (!form||btn.type==='button'||(pickerForm.origin===location.origin&&pickerForm.pathname.startsWith('/addressbook/')&&(!form.target||form.target==='_self')))){
  candidate.b.click();if(select==='edit')return {opened:true};return {matches:candidates.length,selected:true};
 }
 return {matches:candidates.length,buttons:buttons.length,reason:candidate?[btn.tagName,btn.type,pickerForm?.origin===location.origin,pickerForm?.pathname.startsWith('/addressbook/')].join('/'):candidates.map(c=>clean(c.row.innerText).replace('경기용인시','경기도용인시').length-expected.length).join('/'),active:candidates.filter(c=>c.active).length};
}
function saveRecipient(d){
 const params=new URL(location.href).searchParams;
 if(location.origin!=='https://id.coupang.com'||(d.editId?(!/^\d+$/.test(d.editId)||location.pathname!=='/addressbook/'+d.editId+'/edit'):location.pathname!=='/addressbook/new')||!d.checkout||
  params.getAll('checkoutId').join(',')!==d.checkout||params.getAll('addressSnapshotId').some(Boolean)||params.getAll('addressId').some(v=>v&&v!==d.editId))return {error:'배송지 추가 경로'};
 const clean=s=>String(s||'').replace(/[\s,()-]/g,'');
 const find=s=>document.querySelector(s)?.value;
 const boxes=[...document.querySelectorAll('input[type=checkbox],[role=checkbox]')];
 const text=clean(document.body.innerText);
 if(!text.includes('기본배송지')||!boxes.length||boxes.some(el=>el.checked||el.indeterminate||el.getAttribute('aria-checked')==='true'))return {error:'기본 배송지 미선택'};
 const phone=clean(find('#addressBookCellphone,#addressbookCellphone,input[name=recipientCellphone]')).replace(/^82/,'').replace(/^0/,'');
 if(!phone||phone!==clean(d.phone).replace(/^0/,'')||clean(find('#addressBookRecipient,#addressbookRecipient,input[name=recipientName]'))!==clean(d.receiver_name))return {error:'수령인·연락처 대조'};
 if(clean(find('#addressBookAddressDetail,#addressbookAddressDetail,input[name=addressDetail]'))!==clean(d.receiver_address2)||
  !text.includes(clean(d.receiver_address1))||!text.includes(d.receiver_zipcode)||!text.includes('문앞'))return {error:'우편번호·배송지·요청사항 대조'};
 const buttons=[...document.querySelectorAll('button')].filter(b=>b.getClientRects().length&&b.innerText.trim()==='저장'&&!b.disabled&&b.getAttribute('aria-disabled')!=='true');
 if(buttons.length!==1)return {error:'배송지 저장 버튼'};
 buttons[0].click();return {sent:true};
}
// Compare the shipping address, never the purchaser or the billing address.
function verifyDelivery(d){
 if(location.origin!=='https://checkout.coupang.com'||!/^\/direct\/checkout\/\d+\/?$/.test(location.pathname))return {};
 const text=document.body.innerText;
 const clean=s=>String(s||'').replace(/[\s,()-]/g,'').replace(/^경기(?!도)/,'경기도');
 const head=text.split(/배송\s*요청사항/)[0],parts=head.split(/배송지\s*변경/);
 if(parts.length!==2)return {};
 const name=clean(d.receiver_name),recipient=clean(parts[0].split('배송지').pop()).replace(/^\|/,'');
 const address=clean(parts[1].split(/휴대폰|연락처/)[0].replace(/\s+\([^()]*,[^()]*\)\s*$/,'')).replace(/^(최근배송지|기본배송지)/,'').replace(/^경기(?!도)/,'경기도');
 const phone=String(d.phone||'').replace(/\D/g,'');
 const expected=clean(d.receiver_address1)+clean(d.receiver_address2);
 const memo=clean(text.split(/배송\s*요청사항/)[1]?.split(/배송\s*1건/)[0]).replace(/^변경/,'');
 const ok=name&&phone.length>=9&&expected&&address===expected&&clean(parts[1]).endsWith(phone.slice(-4))&&
  (recipient===name||recipient===name[0]+'*'.repeat(Math.max(0,name.length-2))+name.at(-1))&&memo==='문앞';
 return {ok:!!ok,checks:[address===expected,clean(parts[1]).endsWith(phone.slice(-4)),recipient===name||recipient===name[0]+'*'.repeat(Math.max(0,name.length-2))+name.at(-1),memo==='문앞']};
}
async function finishDirect(center,id,p,first,amount,fresh,reviewOnly=false,expectedCost,approve,mark=()=>{}){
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
   const selected=await inject(id,moneyOnly,first.cart?.url||null);
   funding=selected.note||'쿠페이머니 확인 필요';
   step=funding;
   if(funding!=='쿠페이머니 선택됨')throw Error();
   await show(funding+' · 배송지 준비 중');
   if(!selected.already)await delay(600);
   await check();mark('쿠페이');
  }
  if(first.cardReview){
   step='법인카드·카드사·끝 4자리·일시불';
   const {issuer,last4}=first.cardReview;
   if(!first.cart||money||!(await inject(id,selectCorporate,first.cart.url,issuer,last4)).ok)throw Error();
   funding='법인카드 일시불 선택됨';
   await check();
  }
  let expenseStatus='';
  const current=first.applyAddress&&await inject(id,()=>{
   const match=location.pathname.match(/^\/direct\/checkout\/(\d+)$/);
   return {checkout:match?.[1],receipt:document.body.innerText.split(/\n\s*현금영수증\s*\n/)[1]?.slice(0,80).replace(/\s/g,'')};
  });
  const resume=first.applyAddress&&first.preview&&first.pairPreview&&reviewOnly&&money&&!first.cart&&
   (await chrome.scripting.executeScript({target:{tabId:id,allFrames:true},func:()=>location.origin==='https://id.coupang.com'&&['/addressbook/new','/addressbook/picker'].includes(location.pathname)})).some(f=>f.result);
  if(first.editExisting&&resume)throw Error();
  const verifyOnly=!first.editExisting&&first.applyAddress&&first.preview&&first.pairPreview&&reviewOnly&&money&&!first.cart&&!resume&&
   await inject(id,()=>!/(최근|기본)\s*배송지/.test(document.body.innerText.split(/배송\s*요청사항/)[0])&&document.body.innerText.includes('지출증빙'));
  if(resume||verifyOnly){
   if(!current.checkout||!current.receipt?.includes(number.slice(0,2)+'******'+number.slice(-2)+'(지출증빙)'))throw Error();
   expenseStatus='기존 지출증빙 표시 대조';
  }else if(first.pairPreview&&money){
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
  mark('증빙');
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
  const apply=first.applyAddress===true&&first.preview&&first.pairPreview&&reviewOnly&&money&&!first.cart&&!!expenseStatus;
  if(first.applyAddress&&(!apply||first.delivery.entry&&first.delivery.entry.mode!=='open'))throw Error();
  let sub=await frame();
  if(sub&&!resume){step='이미 열린 배송지 양식 검토';throw Error();}
  step='전용 배송지 설정';
  const slot=first.preview||first.pairPreview?null:await deliverySlot(p);
  if(slot&&(!/^[0-9]+$/.test(slot.id)||!slot.tags?.length))throw Error();
  const selectApplied=async d=>{
   step='주문서 수령인·배송지·메모 최종 대조';
   for(let n=0;n<32;n++){
    await delay(350);
    if(!await frame()&&(await inject(id,verifyDelivery,d)).ok){
     await check();
     await show(spec.option+' · '+spec.cost+'원 · 배송지 저장·선택 및 주문서 대조 완료 · '+(first.editExisting?'문 앞 · 비밀번호 없이 출입 가능':'문 앞')+' · '+funding+' · '+expenseStatus+' · 결제 금지');
     return {ready:true,applied:true,spec};
    }
   }
   throw Error();
  };
  if(verifyOnly){
   const result=await inject(id,verifyDelivery,first.delivery);
   if(!result.ok){step='주문서 검증 '+(result.checks?.map((v,i)=>v?'':['주소','전화','이름','메모'][i]).filter(Boolean).join(' ')||'표시 형식');throw Error();}
   return await selectApplied(first.delivery);
  }
  if(resume&&sub?.result==='/addressbook/picker'){
   await check();
   const found=await run(sub,selectSavedRecipient,{...first.delivery,checkout:current.checkout},true);
   if(!found.selected){step='저장 주소 후보 '+found.matches+' / '+found.buttons+' · 기존 선택 '+found.active+' · 확인 '+found.reason;throw Error();}
   return await selectApplied(first.delivery);
  }
  let editId;let path=slot?'/addressbook/'+slot.id+'/edit':'/addressbook/new';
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
   if(first.editExisting){
    if(!apply)throw Error();
    step='주문과 일치하는 기존 배송지 수정';
    pick=await run(sub,selectSavedRecipient,{...first.delivery,checkout:current.checkout},'edit');
    if(!pick.opened)throw Error();
    step='기존 배송지 수정 화면';
    for(let i=0;i<30;i++){
     await delay(250);
     const f=await frame();
     editId=f?.result?.match(/^\/addressbook\/(\d+)\/edit$/)?.[1];
     if(editId){path=f.result;break;}
    }
    if(!editId)throw Error();
    sub=await frame();
    if(sub?.result!==path)throw Error();
   }else if(slot){
    step='전용 배송지 목록 대조';
    const {phones}=await run(sub,editSlot);
    const tags=await Promise.all(phones.map(phoneTag));
    const matches=tags.map((tag,i)=>slot.tags.includes(tag)?i:-1).filter(i=>i>=0);
    if(matches.length!==1)throw Error();
    const i=matches[0];
    priorTag=tags[i];nextTag=await phoneTag(first.delivery.phone);
    pick=await run(sub,editSlot,{i,phone:phones[i]});
   }else{
    if(apply){
     const before=await run(sub,selectSavedRecipient,{...first.delivery,checkout:current.checkout},false);
     if(before.matches!==0){step='동일 배송지 중복 저장 방지';throw Error();}
    }
    step='배송지 추가 버튼';
    pick=await run(sub,addressPicker);
   }
   if(!pick.opened){step=pick.error||step;throw Error();}
   step=slot?'전용 배송지 고유번호':'새 배송지 화면 연결';
   if(!editId)sub=await waitFrame(path);
  }
  await check();
  step=slot||editId?'전용 배송지 수정':'새 배송지 입력';
  step+=' 경로';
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
  step='수정 양식 채우기';
  const done=resume?{ok:true}:await run(sub,prepare,{mall:p.mall,delivery,slotId:editId||slot?.id});
  if(!done.ok){step=done.message||step;throw Error();}
  mark('주소입력');
  step='입력 후 배정 대조';
  await check();
  if(slot&&!first.pairPreview)await chrome.storage.local.set({[slotKey(p)]:{id:slot.id,tags:[...new Set([priorTag,nextTag])]}});
  if(!first.pairPreview)await chrome.storage.local.set({[key]:'review'});
  let memoNote='';
  if(first.moneyReview||entry||money||first.delivery.delivery_memo||shop){
   const door=/^(?:문앞|infrontofthedoor|atthedoor|leav(e|eit)atthedoor)$/i.test(String(first.delivery.delivery_memo||'').replace(/\s/g,''));
   let memo='배송메모 확인 필요';
   if(door){
    step='배송 요청 팝업';
    const result=await run(sub,async (entry,apply)=>{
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
       if(entry.mode==='open'){
        if(apply){
         const btn=[...doc.querySelectorAll('button')].filter(e=>e.getClientRects().length&&!e.disabled&&e.innerText.replace(/\s/g,'')==='동의하고저장하기');
         if(btn.length!==1||!selected()||!chosen())return {};
         btn[0].click();
         for(let n=0;n<32&&picker();n++)await new Promise(r=>setTimeout(r,200));
         if(picker())return {};
        }
        return {ok:true,access:true};
       }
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
    },entry||null,first.applyAddress===true);
    step='공동현관 검증';
    if(result.ok)memo=result.access?(entry.mode==='open'?'문 앞 · 비밀번호 없이 출입 가능 확인':'문 앞 · 공동현관 입력 확인'):'문 앞 선택 확인 · 공동현관 확인 필요';
   }
   memoNote=' · '+memo;
   if(shop){
    step='요청사항 저장 후 배정';
    if(editId)await delay(800);
    await check().catch(e=>{if(['배정 변경','작업 탭 변경','주문서 변경'].includes(e.message))step+=' '+e.message;throw e;});
    step='요청사항 입력 결과';
    if(!door||!memo.startsWith('문 앞')||!memo.endsWith('확인')||memo.includes('확인 필요')){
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
   mark('배송메모');
   step='배송지 저장 전 배정';
   if(first.pairPreview){
    await check();
    if(apply){
     step=editId?'기존 배송지 저장':'새 배송지 저장';
     const saved=await run(sub,saveRecipient,{...delivery,editId,checkout:current.checkout});
     if(!saved.sent){step=saved.error||step;throw Error();}
     step='저장 후 배송지 목록 대조';
     let picked=false;
     for(let n=0;n<40;n++){
      await delay(300);
      const form=await frame();
      if(!form){picked=true;break;}
      if(form.result!=='/addressbook/picker')continue;
      const row=await run(form,selectSavedRecipient,{...delivery,checkout:current.checkout},false);
      if(row.matches>1&&!editId){step='저장된 배송지 중복';throw Error();}
      if(row.matches===1||editId&&row.matches===2){
       await check();
       const selected=await run(form,selectSavedRecipient,{...delivery,checkout:current.checkout},true);
       if(!selected.selected)throw Error();
       picked=true;break;
      }
     }
     if(!picked)throw Error();
     return await selectApplied(delivery);
    }
    await show(spec.option+' · '+spec.cost+'원 · 배송지 양식 입력만 완료 (저장·선택 안 함) · '+memo+' · '+funding+' · '+expenseStatus+' · 시험 결제 금지');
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
 }catch(e){if(first.cart)throw Error(step+' · '+(['작업 탭 변경','배송·증빙 변경','주문서 또는 계정 변경','배정 또는 주문 변경'].includes(e.message)?e.message:'확인 필요'));return show('중지 · '+step+' 확인 필요 · 결제 안 함');}
}
function addressPickerCheck(path){
 return {form:location.origin==='https://id.coupang.com'&&location.pathname===path};
}
