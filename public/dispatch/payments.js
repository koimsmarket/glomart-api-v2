'use strict';
function paymentEditor(root,data,saveAction){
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
   refresh(saveAction,{shop:code,revision:String(old.revision||0),card:card.value||null,money:money.value||null,preferred:pref.value||null,issuer:card.value?issuer.value:null,last4:card.value?last.value:null});
  });
 }
}
