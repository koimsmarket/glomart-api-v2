'use strict';
const $=id=>document.getElementById(id);
function add(root,tag,text,cls=''){
 const e=document.createElement(tag);e.textContent=text;e.className=cls;root.append(e);return e;
}
function btn(root,text,fn,danger=false){
 const el=add(root,'button',text,danger?'warn':'');el.type='button';el.onclick=fn;
}
let busy=false;
async function api(action,body={}){
 const r=await fetch('/api/dispatch/'+action,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body),cache:'no-store'});
 if(r.status===401)throw Error('본사 관리자 로그인과 권한을 확인하세요.');
 const data=await r.json();
 if(!r.ok)throw Error(data.error||'로그인과 권한을 확인하세요.');
 return data;
}
function mall(x){return x==='CPKR'?'쿠팡':'알리';}
function shop(code){return code==='AG000001'?'더존샵 · '+code:code;}
async function refresh(action,body){
 if(busy)return;
 busy=true;
 const msg=$('msg'),root=$('work');
 msg.textContent='확인 중…';root.replaceChildren();$('management').replaceChildren();
 try{
  if(action)await api(action,body);
  const params=new URL(location.href).searchParams;
  const order=params.get('order'),vendor=params.get('mall');
  if(action==='paidImport'){
   add(root,'h2',body.order+' · 발주 완료 기록 저장됨');
   add(root,'p','쿠팡 '+body.vendor+' · '+body.cost.toLocaleString('ko-KR')+'원 · 새 주문이나 결제는 실행하지 않았습니다.');
  }else if(order){
   if(vendor==='CPKR'&&/^\d{8}-A\d{7}$/.test(order)){
    btn(root,order+' · 누락된 가격 초과 푸시 발송',async()=>{
     if(busy||!confirm(order+' 주문자에게 기존 미열람 취소 안내 푸시를 전송할까요? 주문은 변경되지 않습니다.'))return;
     busy=true;
     try{await api('priceNotice',{order,confirmed:true});msg.textContent='푸시 발송 대기 중입니다.';}
     catch(e){msg.textContent=e.message;}finally{busy=false;}
    });
   }
   const x=await api('selection',{order,mall:vendor});
   const panel=add(root,'section','');
   add(panel,'h2',order+' · '+mall(vendor));
   add(panel,'p','판매 귀속  '+shop(x.shop)+'　│　현재 담당자  '+(x.assignee||'미배정'));
   const row=add(panel,'div','','row');
   const sel=add(row,'select','');sel.setAttribute('aria-label','발주 담당자 선택');
   add(sel,'option','발주 담당자 선택').value='';
   for(const p of x.people){
    const label=[shop(p.shop),p.member_id,p.kind==='HQ'?'본사 지정':'등록사업자',Number(p.profiles)?'계정 '+p.profiles+'개':'계정 연결 필요'].join(' · ');
    add(sel,'option',label).value=p.member_id;
   }
   if(x.profiles?.length){
    const paid=add(panel,'section','');
    add(paid,'h3','쿠팡 기결제 등록');
    add(paid,'p','미배정 단일 상품만 등록합니다. 쿠팡 주문 상세에서 옵션과 수량을 확인하세요. 추가 주문이나 결제 없이 선택한 샵의 발주 완료로 기록됩니다.');
    const who=add(paid,'select','');
    add(who,'option','실제 결제 프로필 선택').value='';
    for(const p of x.profiles)add(who,'option',[shop(x.shop),p.member_id,p.pc,p.profile].join(' · ')).value=p.id;
    const input=label=>{
     const el=add(paid,'input','');el.inputMode='numeric';el.placeholder=label;el.setAttribute('aria-label',label);return el;
    };
    const number=input('쿠팡 주문번호'),price=input('실제 결제액(원)');
    const review=add(paid,'div','');
    for(const el of [who,number,price])el.oninput=()=>review.replaceChildren();
    btn(paid,'기결제 대조',()=>{
     review.replaceChildren();
     const profile=x.profiles.find(p=>String(p.id)===who.value);
     if(!profile||!/^\d{9,25}$/.test(number.value)||!/^\d{1,12}$/.test(price.value)||!Number(price.value)){
      review.textContent='프로필, 쿠팡 주문번호와 실제 결제액을 확인하세요.';return;
     }
     const body={order,mall:vendor,work:x.work,profile:profile.id,member:profile.member_id,payer:x.shop,vendor:number.value,cost:Number(price.value),confirmed:true};
     add(review,'p',[order,'쿠팡 '+body.vendor,body.cost.toLocaleString('ko-KR')+'원',shop(body.payer),body.member].join(' · '));
     btn(review,'대조 완료 · 발주 완료 기록',()=>refresh('paidImport',body));
    });
   }
   const save=(person)=>{
    const dest=person?shop(person.shop)+' · '+person.member_id:'미배정';
    if(!confirm(order+' · '+mall(vendor)+'\n'+(x.assignee||'미배정')+' → '+dest+'\n판매 귀속은 유지됩니다. 담당자를 변경할까요?'))return;
    refresh('assign',{order,mall:vendor,work:x.work,revision:x.revision,confirmed:true,member:person?.member_id||null,shop:person?.shop});
   };
   btn(row,x.assignee?'재배정':'배정',()=>{
    const p=x.people.find(p=>p.member_id===sel.value);
    if(!p){sel.focus();msg.textContent='담당자를 선택하세요.';return;}
    save(p);
   });
   if(x.assignee)btn(row,'배정 취소',()=>save(null),true);
   add(panel,'small','배정 후 담당자가 발주센터에 로그인해 시작합니다. 다른 샵을 선택하면 그 담당자에게 발주에 필요한 배송지가 제공됩니다.');
  }
  management(await api('admin'));
  showPolicy(await api('policy'));
  msg.textContent=action==='assign'?'담당자 배정을 저장했습니다.':action?'변경 사항을 저장했습니다.':'';
 }catch(e){msg.textContent=e.message;}
 finally{busy=false;}
}
function management(data){
 $('admin').hidden=false;
 const root=$('management');
 add(root,'h2','사업자별 쿠팡 결제수단');
 add(root,'small','쿠팡에서 이미 사용 가능한 수단을 지정합니다. 카드 등록·충전·결제는 쿠팡에서 직접 진행하세요. 쿠페이머니는 지출증빙 설정을 확인하세요.');
 for(const {shop:code} of data.payers){
  const profiles=data.profiles.filter(x=>x.shop===code&&x.mall==='CPKR');
  const old=data.payments.find(x=>x.shop===code)||{};
  const panel=add(root,'section','');
  add(panel,'h3',shop(code));
  const row=add(panel,'div','','row');
  function select(name,opts,val){
   const el=add(add(row,'label',name),'select','');
   for(const [k,v] of opts)add(el,'option',v).value=k;
   el.value=val||'';return el;
  }
  const opts=[['','미등록'],...profiles.map(x=>[x.id,x.member_id+' · '+x.pc+' · '+x.profile])];
  for(const k of [old.card_profile,old.money_profile])if(k&&!opts.some(o=>String(o[0])===String(k)))opts.push([k,'연결 해제됨 · 다시 지정']);
  const card=select('법인카드 계정',opts,old.card_profile);
  const issuer=select('카드사',[['','선택'],...['하나','우리','신한','KB국민','BC','삼성','롯데','현대','NH농협','기업','기타'].map(x=>[x,x])],old.issuer);
  const last=add(add(row,'label','카드 끝 4자리'),'input','');
  last.maxLength=4;last.size=5;last.inputMode='numeric';last.autocomplete='off';last.value=old.last4||'';
  const money=select('쿠페이머니 계정',opts,old.money_profile);
  const pref=select('기본 결제수단',[['','미지정'],['CARD','법인카드 일시불'],['MONEY','쿠페이머니']],old.preferred);
  const note=add(panel,'small','');
  btn(row,'결제수단 저장',()=>{
   if(card.value&&(!issuer.value||!/^\d{4}$/.test(last.value))){note.textContent='카드사와 끝 4자리를 확인하세요.';return;}
   if((pref.value==='CARD'&&!card.value)||(pref.value==='MONEY'&&!money.value)||(!pref.value&&(card.value||money.value))){note.textContent='등록된 결제수단 중 기본값을 선택하세요.';return;}
   refresh('savePayment',{shop:code,revision:String(old.revision||0),card:card.value||null,money:money.value||null,preferred:pref.value||null,issuer:card.value?issuer.value:null,last4:card.value?last.value:null});
  });
 }
 add(root,'h2','대금 부담 사업자 확인 · '+data.pending.length+'건');
 for(const r of data.pending){
  const row=add(root,'div',[r.order_no,r.vendor_no,r.cost+'원','판매 '+(r.sales_shop||'미지정'),'배정 '+r.assigned_shop,'담당 '+r.operator_id,'대금 '+shop(r.payer_shop)].join(' · '),'row');
  btn(row,'증빙 확인',()=>{
   const evidence=prompt('실제 대금 부담 사업자가 '+shop(r.payer_shop)+'인지 대조한 근거를 입력하세요. 카드번호 등 개인정보는 제외하세요.');
   if(evidence&&confirm('대금 부담 사업자를 '+shop(r.payer_shop)+'으로 확정할까요?'))refresh('payerConfirm',{job:r.job_id,order:r.order_no,payer:r.payer_shop,confirmed:true,evidence});
  });
 }
 add(root,'h2','월별 발주 실적 · 최근 100개 집계');
 add(root,'small','발주 완료 기록일 기준 · 대금 부담 확정 건수 및 공급처 결제액입니다. 취소·환불 차감 전입니다.');
 for(const r of data.stats)add(root,'div',[r.month,'대금 '+shop(r.payer_shop),'담당 '+r.operator_id,r.n+'건',Number(r.cost).toLocaleString()+'원'].join(' · '),'row');
 add(root,'h2','담당자');
 for(const g of data.grants){
  const row=add(root,'div',[shop(g.shop),g.member_id,g.kind==='HQ'?'본사 지정':'등록사업자',g.enabled?'승인':'중지'].join(' · '),'row');
  if(g.enabled)btn(row,'권한 중지',()=>confirm(g.member_id+' 발주 권한을 중지할까요?')&&refresh('grant',{member:g.member_id,shop:g.shop,kind:g.kind,enabled:false}),true);
 }
 add(root,'h2','연결된 Chrome 프로필');
 for(const p of data.profiles){
  const row=add(root,'div',['#'+p.id,shop(p.shop),p.member_id,mall(p.mall),p.login,p.pc,p.profile].join(' · '),'row');

  btn(row,'연결 해제',()=>confirm('진행 중인 건이 없으면 연결을 해제합니다.')&&refresh('disable',{id:p.id}),true);
 }
 add(root,'h2','진행 중 · '+data.jobs.length+'건');
 for(const j of data.jobs){
  const row=add(root,'div',[j.order_no,shop(j.shop),mall(j.mall),j.member_id,'#'+j.profile_id,j.state==='VERIFY'?'결제 결과 확인 필요':'상품 확인 중'].join(' · '),'row');
  if(j.state==='VERIFY'){
   const sel=add(row,'select','');add(sel,'option','실제 대금 부담 사업자 선택').value='';
   for(const p of data.payers)add(sel,'option',shop(p.shop)).value=p.shop;
   btn(row,'기결제 확인 기록',()=>{
   if(!sel.value)return sel.focus();
   if(prompt('공급처에서 이미 결제한 내역을 대조한 경우에만 글로마트 주문번호를 입력하세요.')!==j.order_no)return;
   const vendor=prompt('공급처 주문번호'),cost=Number(prompt('실제 결제액(원)')),reason=prompt('대조 근거를 적어 주세요. 개인정보는 제외하세요.');
   if(reason&&vendor&&cost&&confirm(vendor+' · '+cost+'원 발주 완료를 기록할까요?'))refresh('reconcile',{payer:sel.value,job:j.id,profile:j.profile_id,order:j.order_no,confirmed:true,vendor,cost,reason});
  });}
  btn(row,'미발주 확인 후 해제',()=>{
   if(prompt('담당자의 작업 중단과 공급처 미주문을 모두 확인한 경우에만 글로마트 주문번호를 입력하세요.')!==j.order_no)return;
   const reason=prompt('미발주 확인 근거를 적어 주세요. 개인정보는 제외하세요.');
   if(reason)refresh('release',{id:j.id,order:j.order_no,noPurchase:true,reason});
  },true);
 }
}
$('approval').onsubmit=e=>{e.preventDefault();const b=Object.fromEntries(new FormData(e.target));if(confirm(b.member+' / '+b.shop+' / '+b.kind+' 권한을 승인할까요?'))refresh('grant',{...b,enabled:true});};
$('refresh').onclick=()=>refresh();
window.addEventListener('pagehide',()=>{$('work').replaceChildren();$('management').replaceChildren();});
window.addEventListener('pageshow',()=>refresh());

function showPolicy({policy:p,alerts,failed}){
 const f=$('settings'),e=f.elements,out=$('alerts');
 e.enabled.checked=p.enabled;e.minutes.value=p.minutes;e.margin.value=(p.margin_bp/100).toFixed(2);
 e.parents.value=Object.entries(p.parents).map(x=>x.join(' ')).join('\n');
 f.querySelector('button').disabled=false;
 f.onsubmit=ev=>{
  ev.preventDefault();
  const pairs=e.parents.value.trim().split(/\n/).filter(x=>x.trim()).map(x=>x.trim().split(/\s+/));
  if(pairs.some(x=>x.length!==2)||new Set(pairs.map(x=>x[0])).size!==pairs.length)return alert('하위 샵별로 상위 등록샵을 한 곳만 입력하세요.');
  if(confirm(e.enabled.checked?'신규 결제 건과 기존 자동 대기 건을 처리합니다. 결제는 직접 합니다. 설정을 저장할까요?':'자동 준비를 중지하고 설정을 저장할까요?'))
   refresh('policy',{save:true,enabled:e.enabled.checked,minutes:Number(e.minutes.value),margin_bp:Math.round(Number(e.margin.value)*100),parents:Object.fromEntries(pairs),revision:p.revision});
 };
 out.replaceChildren();
 add(out,'h2','자동 준비 현황 · 동기화 확인 필요 '+failed+'건');
 for(const a of alerts)add(out,'div',[a.order_no,a.member_id,a.state==='VERIFY'?'결제 결과 확인 필요':a.note,a.quote&&Number(a.quote).toLocaleString()+'원'].filter(Boolean).join(' · '),'row');
}
