'use strict';
// Shared rate validation and estimates. No ledger writes or wallet transfers.
(function(){
 const defaults={step1:'1.20',step2:'0.60',step3:'0.30',step4:'0.20',step5:'0.10',smartfit:'1.00',business:'3.30',individual:'1.70'};
 const fields=Object.keys(defaults);
 function bp(v){
  if(typeof v!=='string'||!/^\d{1,3}(?:\.\d{1,2})?$/.test(v)||Number(v)>100)throw Error('0~100% 범위에서 소수 둘째 자리까지 입력하세요.');
  return Math.round(Number(v)*100);
 }
 function validate(rates){
  if(!rates||Object.keys(rates).length!==fields.length)throw Error('수수료 항목을 확인하세요.');
  const values=fields.map(k=>bp(rates[k]));
  const common=values.slice(0,6).reduce((a,b)=>a+b,0);
  if(values[6]<values[7])throw Error('판매와 발주 합계는 판매 기본 이상이어야 합니다.');
  if(common+Math.max(values[6],values[7])>10000)throw Error('수수료 합계가 100%를 초과합니다.');
  return rates;
 }
 // Apply once per eligible net product line. Purchase by the seller is eligible too.
 function sellerShare(rates,amount,kind,smartfit){
  validate(rates);
  if(!Number.isSafeInteger(amount)||amount<0||amount>1e10||!['business','individual'].includes(kind)||typeof smartfit!=='boolean')throw Error('판매 조건을 확인하세요.');
  const margin=Math.floor(amount*bp(rates[kind])/10000);
  const fit=smartfit?Math.floor(amount*bp(rates.smartfit)/10000):0;
  return {margin,smartfit:fit,total:margin+fit};
 }
 function preview(rates,buyer,amount){
  validate(rates);
  if(!Number.isSafeInteger(amount)||amount<1||amount>1e10)throw Error('순상품 결제금액을 1~100억 원 사이의 정수로 입력하세요.');
  const ref=fields.slice(0,5).map(k=>bp(rates[k]));
  const total=ref.reduce((a,b)=>a+b,0)+bp(rates.smartfit)+bp(buyer);
  const money=b=>Math.floor(amount*b/10000);
  const shared=ref.reduce((a,b)=>a+money(b),0)+money(bp(rates.smartfit))+Math.floor(money(bp(buyer))/10)*10;
  return ['business','individual'].map(k=>({percent:((total+bp(rates[k]))/100).toFixed(2),amount:shared+money(bp(rates[k]))}));
 }
 if(typeof module!=='undefined'&&module.exports){module.exports={defaults,validate,preview,sellerShare};return;}
 const el=id=>document.getElementById(id);
 const labels=['추천 1단계','추천 2단계','추천 3단계','추천 4단계','추천 5단계','스마트핏','판매+발주 합계','판매 기본'];
 const key='shop_commission_draft';
 function values(){return Object.fromEntries(fields.map(k=>[k,el('rate_'+k).value]));}
 function calculate(){
  const out=el('commissionPreview'),seller=el('commissionSeller');
  seller.textContent='';
  try{
   const rows=preview(values(),el('gmGpayRewardPercent').value,Number(el('commissionPaid').value));
   seller.textContent=['business','individual'].map((k,i)=>{
    const share=sellerShare(values(),Number(el('commissionPaid').value),k,true);
    return (i?'판매만 ':'판매+발주 ')+share.total.toLocaleString('ko-KR')+'원';
   }).join(' / ');
   out.textContent=rows.map((r,i)=>(i?'판매만 ':'판매+발주 ')+r.percent+'% · '+r.amount.toLocaleString('ko-KR')+'원').join(' / ');
  }catch(e){out.textContent=e.message;}
 }
 window.paintCommissionDraft=items=>{
  const panel=el('commissionPanel');
  if(!panel||panel.dataset.dirty)return;
  const row=items.find(r=>r.config_key===key);
  const status=el('commissionStatus');
  panel.disabled=true;
  try{
   const rates=row?validate(JSON.parse(row.config_value)):defaults;
   el('commissionFields').innerHTML=fields.map((k,i)=>'<label>'+labels[i]+' (%) <input id="rate_'+k+'" type="number" min="0" max="100" step="0.01" style="width:90px" value="'+rates[k]+'"></label>').join('');
   panel.oninput=()=>{panel.dataset.dirty='1';status.textContent='저장 전';calculate();};
   el('gmGpayRewardPercent').oninput=calculate;
   status.textContent=row?'저장된 설정':'기본 제안값';
   panel.disabled=false;
   calculate();
  }catch(e){status.textContent='설정 조회 실패';}
 };
 window.saveCommissionDraft=async()=>{
  const panel=el('commissionPanel'),status=el('commissionStatus');
  if(panel.disabled)return;
  panel.disabled=true;
  try{
   const rates=validate(values());
   const password=await window.GMBuilderAskAdminPassword();
   if(!password)return;
   const body={config_key:key,config_value:JSON.stringify(rates),value_type:'JSON',category:'GPAY',mode:'FIXED',enabled:true,description:'신규 주문 추천인 및 샵 수수료율'};
   const r=await fetch(API+'/api/gm/builder/config',{method:'POST',headers:{'Content-Type':'application/json','x-gm-builder-admin-password':password},body:JSON.stringify(body)});
   if(!r.ok||!(await r.json()).ok)throw Error('관리자 인증과 입력값을 확인하세요.');
   delete panel.dataset.dirty;
   status.textContent='수수료율 저장 완료 · 실제 지급 없음';
  }catch(e){status.textContent=e.message;}
  finally{panel.disabled=false;}
 };
})();
