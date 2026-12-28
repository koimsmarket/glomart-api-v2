'use strict';
function paymentEditor(root,data,saveAction){
 add(root,'h2','자동발주 결제수단');
 for(const {shop:code} of data.payers){
  const profiles=data.profiles.filter(x=>x.shop===code&&x.mall==='CPKR');
  const old=data.payments.find(x=>x.shop===code)||{};
  const panel=add(root,'section','');
  add(panel,'h3',shop(code));
  add(panel,'p','1. 결제 방식 선택');
  const choices=add(panel,'div','','row');
  const fields=add(panel,'div','');
  const note=add(panel,'small','');
  note.setAttribute('role','status');
  const drafts={};
  const buttons=[];
  function show(mode){
   note.textContent='';
   fields.replaceChildren();
   for(const b of buttons){
    const on=b.value===mode;
    b.setAttribute('aria-pressed',String(on));
    b.style.background=on?'#075c70':'#eef4f8';
    b.style.color=on?'white':'#163349';
   }
   if(!mode)return;
   const card=mode==='CARD',bank=mode==='TRANSFER';
   const d=drafts[mode]??={profile:(card?old.card_profile:bank?old.transfer_profile:old.money_profile)||'',
    issuer:old.issuer||'',bank:old.bank||'',last:bank?old.account_last4||'':old.last4||''};
   add(fields,'p','2. '+(card?'법인카드 일시불':bank?'계좌이체':'쿠페이머니')+' 상세정보');
   const row=add(fields,'div','','row');
   function control(label,key,opts){
    const el=add(add(row,'label',label),opts?'select':'input','');
    if(opts)for(const [k,v] of opts)add(el,'option',v).value=k;
    el.value=d[key];el.oninput=el.onchange=()=>{d[key]=el.value;note.textContent='';};
    return el;
   }
   const account=control('쿠팡 구매 계정','profile',[['','계정 선택'],...profiles.map(x=>[x.id,x.member_id+' · 프로필 #'+x.id])]);
   if(!account.value&&profiles.length===1&&!d.profile)account.value=profiles[0].id;
   const issuer=card&&control('카드사','issuer',[['','선택'],...['하나','우리','신한','KB국민','BC','삼성','롯데','현대','NH농협','기업','기타'].map(x=>[x,x])]);
   const bankName=bank&&control('은행명','bank');
   if(bank)bankName.maxLength=24;
   const last=(bank||card)&&control(bank?'계좌 끝 4자리':'카드 끝 4자리','last');
   if(last){last.maxLength=4;last.size=5;last.inputMode='numeric';last.autocomplete='off';}
   add(fields,'small',bank?'쿠팡에 등록된 계좌를 지정합니다. 계좌이체는 직접 진행하며 자동발주는 중지됩니다.':card?'등록한 법인카드로 일시불 결제합니다.':'샵에 등록한 사업자등록번호로 지출증빙용 현금영수증을 신청합니다.');
   btn(add(fields,'div','','row'),'기본 결제수단으로 저장',()=>{
    if(!account.value){note.textContent='쿠팡 구매 계정을 선택하세요.';return;}
    if(card&&(!issuer.value||!/^\d{4}$/.test(last.value))){note.textContent='카드사와 카드 끝 4자리를 확인하세요.';return;}
    if(bank&&(!/^[가-힣a-zA-Z ]{1,24}$/.test(bankName.value.trim())||!/^\d{4}$/.test(last.value))){note.textContent='은행명과 계좌 끝 4자리를 확인하세요.';return;}
    const info=card?{card:account.value,issuer:issuer.value,last4:last.value}:bank?{transfer:account.value,bank:bankName.value.trim(),accountLast4:last.value}:{money:account.value};
    refresh(saveAction,{shop:code,revision:String(old.revision||0),preferred:mode,...info});
   });
  }
  for(const [mode,label] of [['MONEY','쿠페이머니'],['CARD','카드'],['TRANSFER','계좌이체']]){
   const b=add(choices,'button',label);
   b.type='button';b.value=mode;b.onclick=()=>show(mode);buttons.push(b);
  }
  show(old.preferred||'');
 }
}
