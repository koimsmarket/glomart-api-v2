'use strict';
(function(){
 const defaults=Object.freeze({threshold:'300000',businessCash:'100.00',smallCash:'0.00',cash:'80.00',domestic:'3.00',foreign:'',local:'10.00'});
 function bp(value){
  if(typeof value!=='string'||!/^\d{1,3}(\.\d{1,2})?$/.test(value)||Number(value)>100)throw Error('비율은 0~100%, 소수 둘째 자리까지 입력하세요.');
  return Math.round(Number(value)*100);
 }
 function validate(p){
  if(!p||Object.keys(p).length!==Object.keys(defaults).length||typeof p.threshold!=='string'||!/^\d{1,12}$/.test(p.threshold))throw Error('소액 기준을 원 단위로 입력하세요.');
  for(const k of Object.keys(defaults))if(k!=='threshold'&&!(k==='foreign'&&p[k]===''))bp(p[k]);
  for(const k of ['domestic','foreign'])if(p[k]!==''&&bp(p[k])*(10000+bp(p.local))>100000000)throw Error('합산 세율이 100%를 초과합니다.');
  return p;
 }
 function tax(total,profile,p=defaults){
  validate(p);
  if(!Number.isSafeInteger(total)||total<0||!['domestic','foreign'].includes(profile)||p[profile]==='')throw Error('원천징수율 미확정 · 정산 보류');
  const amount=(value,rate)=>Number(BigInt(value)*BigInt(bp(rate))/100000n*10n);
  const income_tax=amount(total,p[profile]);
  return {income_tax,local_tax:amount(income_tax,p.local),needs_small_payment_review:income_tax<1000};
 }
 function distribute(total,net,kind,method,p=defaults,requested){
  validate(p);
  if(!Number.isSafeInteger(total)||!Number.isSafeInteger(net)||net<0||net>total||!['business','individual'].includes(kind)
   ||!['cash','gpay'].includes(method)||kind==='business'&&method!=='cash')throw Error('invalid payout');
  const rate=kind==='business'?p.businessCash:total<=Number(p.threshold)?p.smallCash:p.cash;
  const points=Number(BigInt(net)*BigInt(10000-bp(rate))/10000n);
  const limit=kind==='individual'&&total>Number(p.threshold)&&method==='gpay'?net-points:0;
  const gpay_due=requested===undefined?limit:requested;
  if(!Number.isSafeInteger(gpay_due)||gpay_due<0||gpay_due>limit)throw Error('G-PAY 선택 가능 금액은 0~'+limit.toLocaleString('ko-KR')+'원입니다.');
  return {points,cash_due:net-points-gpay_due,gpay_due};
 }
 if(typeof module!=='undefined'&&module.exports){module.exports={defaults,validate,tax,distribute};return;}
 const el=id=>document.getElementById(id),key='shop_monthly_policy';
 const names={threshold:'소액 기준 (원)',businessCash:'등록 사업자 현금 (%)',smallCash:'비등록 소액 현금 (%)',cash:'비등록 일반 현금·G-PAY 합계 (%)',domestic:'내국인 소득세 (%)',foreign:'외국인 소득세 (%)',local:'소득세 대비 지방소득세 (%)'};
 function values(){return validate(Object.fromEntries(Object.keys(defaults).map(k=>[k,el('month_'+k).value])));}
 function preview(){
  const out=el('monthResult');
  try{
   const p=values(),gross=Number(el('monthTotal').value),profile=el('monthProfile').value;
   const business=profile==='business',method=business?'cash':el('monthMethod').value;
   el('monthMethod').disabled=business||gross<=Number(p.threshold);
   const input=el('monthGpay');
   input.disabled=el('monthMethod').disabled||method==='cash';
   const t=business?{income_tax:0,local_tax:0}:tax(gross,profile,p);
   const net=gross-t.income_tax-t.local_tax;
   const r=distribute(gross,net,business?'business':'individual',method,p,input.disabled?0:input.value===''?undefined:Number(input.value));
   const fmt=n=>n.toLocaleString('ko-KR')+'원';
   out.textContent='정산 잔액 '+fmt(net-r.points)+' · 소득세 '+fmt(t.income_tax)+' · 지방소득세 '+fmt(t.local_tax)+' · 현금 '+fmt(r.cash_due)+' · G-PAY '+fmt(r.gpay_due)+' · 적립금 '+fmt(r.points)+(t.needs_small_payment_review?' · 소액 부징수 여부 확인 필요':'');
  }catch(e){out.textContent=e.message;}
 }
 window.paintMonthlyPolicy=items=>{
  const box=el('monthlyPanel');if(!box||box.dataset.dirty)return;
  try{
   const row=items.find(x=>x.config_key===key),p=row?validate(JSON.parse(row.config_value)):defaults;
   const fields=el('monthlyFields');fields.replaceChildren();
   for(const [k,title] of Object.entries(names)){
    const label=document.createElement('label'),input=document.createElement('input');
    label.textContent=title+' ';input.id='month_'+k;input.type='number';input.min='0';input.value=p[k];input.style.width='98px';
    input.step=k==='threshold'?'1':'0.01';if(k!=='threshold')input.max='100';
    if(k==='foreign')input.placeholder='미확정';
    label.append(input);fields.append(label);
   }
   box.oninput=e=>{if(fields.contains(e.target)){box.dataset.dirty='1';el('monthStatus').textContent='저장 전';}preview();};
   box.disabled=false;preview();
  }catch(_){box.disabled=true;el('monthStatus').textContent='설정 조회 실패';}
 };
 window.saveMonthlyPolicy=async()=>{
  const box=el('monthlyPanel'),status=el('monthStatus');if(box.disabled)return;box.disabled=true;
  try{
   const p=values(),password=await window.GMBuilderAskAdminPassword();if(!password)return;
   const body={config_key:key,config_value:JSON.stringify(p),value_type:'JSON',category:'GPAY',mode:'FIXED',enabled:true,description:'월 정산 배분율 및 원천징수율'};
   const r=await fetch(API+'/api/gm/builder/config',{method:'POST',headers:{'Content-Type':'application/json','x-gm-builder-admin-password':password},body:JSON.stringify(body)});
   if(!r.ok||!(await r.json()).ok)throw Error('설정을 저장하지 못했습니다.');
   delete box.dataset.dirty;status.textContent='저장 완료 · 지급 전';
  }catch(e){status.textContent=e.message;}finally{box.disabled=false;}
 };
})();
