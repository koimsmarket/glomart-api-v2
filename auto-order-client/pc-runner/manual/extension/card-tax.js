'use strict';
// Read only the visible purchase breakdown. No approval code or card data.
function readCardTax(lines,url){
 const u=new URL(url), vendor=u.searchParams.getAll('orderId').join(',');
 if(u.origin!=='https://payment.coupang.com'||u.pathname!=='/v2/card-receipt/view'||
    u.searchParams.getAll('cancel').join(',')!=='false'||!/^[1-9]\d{8,24}$/.test(vendor))return;
 const fields=lines.map(x=>x.replace(/\s/g,''));
 if(fields.filter(x=>x.startsWith('주문번호')).length!==1||!fields.includes('주문번호'+vendor)||fields.some(x=>/취소|환불/.test(x)))return;
 const values=[];
 for(const label of ['과세금액','비과세금액','부가세','합계금액']){
  const hits=fields.filter(x=>x.startsWith(label));
  if(hits.length!==1)return;
  const v=hits[0].slice(label.length);
  if(!/^(?:\d+|\d{1,3}(?:,\d{3})+)원$/.test(v))return;
  values.push(Number(v.replace(/[,원]/g,'')));
 }
 const [taxable,nonTaxable,vat,total]=values;
 if(values.every(Number.isSafeInteger)&&total>0&&taxable+nonTaxable+vat===total)return {vendor,taxable,nonTaxable,vat,total};
}
async function collectCardTax(){
 for(let n=0;n<12;n++){
  const tax=readCardTax(Array.from(document.querySelectorAll('li'),e=>e.innerText),location.href);
  if(tax){
   const ok=await chrome.runtime.sendMessage({cardTax:tax}).catch(()=>false);
   const note=document.createElement('div');
   note.textContent=ok?'글로마트 · 카드전표 본사 반영 완료':'글로마트 · 미반영 · 발주센터 로그인과 완료 주문을 확인 후 전표를 새로고침하세요.';
   note.setAttribute('role','status');
   note.style.cssText='padding:10px;background:#eff8ff;color:#123;font:14px sans-serif';
   document.body.append(note);
   addEventListener('beforeprint',()=>note.hidden=true);
   addEventListener('afterprint',()=>note.hidden=false);
   return;
  }
  await new Promise(resolve=>setTimeout(resolve,500));
 }
}
if(typeof document!=='undefined')collectCardTax();
else if(typeof module!=='undefined')module.exports=readCardTax;
