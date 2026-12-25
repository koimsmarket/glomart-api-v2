'use strict';
// Read-only. Each offer must come from its own selected option detail page.
// A price shown alongside a different option never proves identical specifications.
const offerRules=(()=>{
 const clean=s=>s.trim().replace(/\s+/g,' ');
 const positive=n=>Number.isSafeInteger(n)&&n>0;
 const measure=/^([1-9]\d*(?:\.\d+)?|0\.\d*[1-9])\s*(kg|mg|g|ml|l)$/i;
 const rules=[
  {id:'more_for_less',compare:(a,b)=>b.units>a.units&&b.price<a.price}
 ];
 function parse(s){
  if(!s||!s.group||!s.item||!s.vendor||!Array.isArray(s.details))return null;
  const title=clean(s.title).match(/^(.+),\s*([1-9]\d*)개$/);
  if(!title||!s.section||s.section.length>3500)return null;
  const units=Number(title[2]);
  const details=s.details.map(clean).filter(Boolean);
  const measures=details.filter(x=>/^개당\s*(중량|용량|무게)\s*[:：]/.test(x));
  if(measures.length!==1)return null;
  const size=measures[0].split(/[:：]/)[1].trim().match(measure);
  if(!size)return null;
  const unit=size[1]+size[2].toLowerCase();
  const named=title[1].match(/\d+(?:\.\d+)?\s*(?:kg|mg|g|ml|l)\b/ig)||[];
  if(named.length!==1||named[0].replace(/\s/g,'').toLowerCase()!==unit)return null;
  const identity=details.filter(x=>/^쿠팡상품번호\s*[:：]/.test(x));
  if(identity.length!==1||identity[0].split(/[:：]/)[1].replace(/\s/g,'')!==s.group+'-'+s.item)return null;
  const attributes=details.filter(x=>!measures.includes(x)&&!identity.includes(x)&&
   !/^(소비기한|유통기한|총 수량\s*[:：])/.test(x)).sort();
  if(!attributes.length)return null;
  const price=priceFor(rowsOf(s.section),units);
  if(!price||!positive(units))return null;
  return {group:s.group,item:s.item,vendor:s.vendor,name:title[1],unit,attributes,units,...price};
 }
 function rowsOf(section){
  const rows=[];
  for(const line of section.split(/\n/).map(clean).filter(Boolean)){
   if(/^\d+개\s*사면.*절약/.test(line))continue;
   const row=line.match(/^([1-9]\d*)\s*개(?:\s+|$)(.*)$/);
   if(row)rows.push({n:Number(row[1]),text:row[2]});
   else if(rows.length)rows.at(-1).text+=' '+line;
  }
  return rows;
 }
 function priceFor(rows,units){
  const matches=rows.filter(r=>r.n===units);
  if(matches.length!==1)return null;
  const text=matches[0].text;
  if(/품절|판매\s*중|구매\s*불가|웰컴\s*백|첫\s*(구매|주문)|신규|개인\s*전용|한\s*번만|1\s*회|카드\s*할인|회원\s*전용/.test(text))return null;
  const prices=[...text.matchAll(/(?<![\d,.-])(\d{1,3}(?:,\d{3})+|\d+)\s*원/g)];
  if(prices.length!==1)return null;
  const price=Number(prices[0][1].replaceAll(',',''));
  return positive(price)?{price,coupon:/쿠폰/.test(text)}:null;
 }
 // The selector only shortlists counts. Independent detail evidence is mandatory.
 function shortlist(s){
  const a=parse(s);
  if(!a)return [];
  const rows=rowsOf(s.section);
  return rows.map(({n})=>({units:n,...priceFor(rows,n)}))
   .filter(b=>positive(b.units)&&positive(b.price)&&rules.some(r=>r.compare(a,b)))
   .sort((a,b)=>a.price-b.price||a.units-b.units);
 }
 function evaluate(base,others){
  const a=parse(base);
  if(!a)return [];
  const options=others.map(parse).filter(b=>b&&b.group===a.group&&b.item!==a.item&&b.vendor!==a.vendor&&
   b.name===a.name&&b.unit===a.unit&&JSON.stringify(b.attributes)===JSON.stringify(a.attributes));
  return rules.flatMap(rule=>options.filter(b=>rule.compare(a,b)).map(b=>({
   rule:rule.id,unit:a.unit,from:a.units,to:b.units,extra:b.units-a.units,
   before:a.price,after:b.price,saving:a.price-b.price,checkCoupon:a.coupon||b.coupon
  }))).sort((a,b)=>b.saving-a.saving||a.extra-b.extra);
 }
 function message(base,others){
  if(!parse(base))return '현재 옵션의 개당 규격 또는 가격을 확인할 수 없어 비교를 보류합니다.';
  if(!others.length)return '표시된 수량 옵션에 검증된 증량 할인 후보가 없습니다.';
  const best=evaluate(base,others)[0];
  if(!best)return '동일 규격이 확인된 증량 할인 후보가 없습니다.';
  const won=n=>n.toLocaleString('ko-KR')+'원';
  return ['증량 후보 · 개당 '+best.unit+' · 한 묶음 표시가 기준',
   best.from+'개 '+won(best.before)+' → '+best.to+'개 '+won(best.after),
   best.extra+'개 추가 · 표시가 차액 '+won(best.saving),
   (best.checkCoupon?'쿠폰 적용 여부와 ':'')+'배송비 포함 총액을 확인하세요.',
   '고객 동의 전 변경 금지 · 주문은 그대로 유지됩니다.'].join('\n');
 }
 // One ordered bundle can contain many pieces. Never use line quantity as pack size.
 function orderedPack(raw,product){
  const base=parse(raw);
  if(!base||!product)return null;
  const title=clean(String(product.name||'')).match(/^(.+),\s*([1-9]\d*)개$/);
  const option=clean(String(product.option||''));
  if(!title||title[1]!==base.name)return null;
  const units=Number(title[2]);
  if(!positive(units)||!['',title[0],units+'개',base.unit+', '+units+'개'].includes(option))return null;
  const price=priceFor(rowsOf(raw.section),units);
  return price?{units,...price}:null;
 }
 return {evaluate,parse,message,shortlist,orderedPack};
})();
function readCoupangOffers(){
 const url=new URL(location.href);
 if(url.origin!=='https://www.coupang.com'||!/^\/vp\/products\/\d+\/?$/.test(url.pathname))return null;
 const group=url.pathname.split('/')[3],item=url.searchParams.get('itemId'),vendor=url.searchParams.get('vendorItemId');
 if(!/^\d+$/.test(item)||!/^\d+$/.test(vendor)||url.searchParams.getAll('itemId').length!==1||url.searchParams.getAll('vendorItemId').length!==1)return null;
 const parts=document.body.innerText.split(/총\s*수량\s*배송비\s*포함/);
 if(parts.length!==2)return null;
 const end=parts[1].search(/모든\s*옵션\s*보기|절약\s*금액\s*기준/);
 if(end<0||end>3500)return null;
 const labels=Array.from(document.querySelectorAll('li')).filter(e=>e.getClientRects().length&&/^쿠팡상품번호\s*[:：]/.test(e.innerText.trim()));
 if(labels.length!==1)return null;
 const details=Array.from(labels[0].parentElement.children).filter(e=>e.getClientRects().length).map(e=>e.innerText);
 const title=document.title.split(/\s+[-|]\s+/)[0];
 const headings=Array.from(document.querySelectorAll('h1,h2,[role="heading"]')).filter(e=>e.getClientRects().length&&e.innerText.trim()===title);
 if(headings.length!==1)return null;
 return {group,item,vendor,title,section:parts[1].slice(0,end),details};
}
if(typeof module!=='undefined')module.exports={...offerRules,readCoupangOffers};
