'use strict';
// GM_ETA_V001. Snapshot of Cafe24 module/data_ui/GM_CARRIER_CLOSED_DAYS.js.
// Refresh the list with the carrier calendar. Saturday is open.
const closed=new Set([
  "2026-01-01",
  "2026-02-16",
  "2026-02-17",
  "2026-02-18",
  "2026-03-01",
  "2026-03-02",
  "2026-05-01",
  "2026-05-05",
  "2026-05-24",
  "2026-05-25",
  "2026-06-03",
  "2026-06-06",
  "2026-08-14",
  "2026-08-15",
  "2026-08-17",
  "2026-09-24",
  "2026-09-25",
  "2026-09-26",
  "2026-10-03",
  "2026-10-05",
  "2026-10-09",
  "2026-12-25",
  "2027-01-01",
  "2027-02-06",
  "2027-02-07",
  "2027-02-08",
  "2027-02-09",
  "2027-03-01",
  "2027-05-01",
  "2027-05-05",
  "2027-05-13",
  "2027-06-06",
  "2027-06-07",
  "2027-08-14",
  "2027-08-15",
  "2027-08-16",
  "2027-09-14",
  "2027-09-15",
  "2027-09-16",
  "2027-10-03",
  "2027-10-04",
  "2027-10-09",
  "2027-10-11",
  "2027-12-25",
  "2027-12-27"
]);
const DAY=86400000, KST=9*3600000;
function instant(value){
  if(value==null || value==='')return Date.now();
  if(value instanceof Date)return value.getTime();
  let v=String(value).trim();
  if(/^\d{10}(\d{3})?$/.test(v))return Number(v)*(v.length===10?1000:1);
  if(/^\d{4}-\d\d-\d\d[ T]\d\d:\d\d(:\d\d(\.\d+)?)?$/.test(v))v=v.replace(' ','T')+'+09:00';
  return Date.parse(v);
}
function pack(lo,hi=lo){
  return Number.isInteger(lo)&&Number.isInteger(hi)&&lo>=0&&hi>=lo&&hi<=180?lo+'|'+hi:'';
}
function stored(v){
  const m=String(v||'').trim().match(/^(\d{1,3})\s*[|/]\s*(\d{1,3})(?:\s*일)?$/);
  return m?pack(+m[1],+m[2]):'';
}
function normalize(value,at,type,mall){
  const raw=String(value||'').trim().replace(/[（]/g,'(').replace(/[）]/g,')');
  if(!raw)return '';
  const prior=stored(raw);
  if(prior)return prior; // never reapply the cutoff
  const clock=instant(at)+KST;
  if(!Number.isFinite(clock))return '';
  const base=Math.floor(clock/DAY),year=new Date(clock).getUTCFullYear();
  const extra=clock%DAY>=DAY/2?1:0;
  const seller=mall==='ALKR'||!/^(ROCKET|ROCKET_DELIVERY|ROCKET_FRESH|FRESH|BUNDLE|묶음배송|로켓배송|로켓프레시)$/i.test(type||'');
  function daysTo(y,m,d){
    const t=new Date(Date.UTC(y,m-1,d));
    if(t.getUTCMonth()!==m-1||t.getUTCDate()!==d)return NaN;
    return t.getTime()/DAY-base;
  }
  function adjusted(n){
    if(!Number.isInteger(n)||n<0||n>180)return NaN;
    n+=extra;
    // Preserve all days already included by the carrier. Only roll a closed target.
    while(seller&&n<=180){
      const t=new Date((base+n)*DAY);
      if(t.getUTCDay()!==0&&!closed.has(t.toISOString().slice(0,10)))break;
      n++;
    }
    return n;
  }
  const dateText=raw.replace(/\b(\d{4})-(\d\d)-(\d\d)\b/g,'$1년 $2월 $3일');
  let m=dateText.match(/(?:(\d{4})\s*(?:년|[./-])\s*)?(\d{1,2})\s*(?:월|[/])\s*(\d{1,2})\s*일?(?:\s*\([^)]*\))?(?:\s*[-~–—]\s*(?:(\d{1,2})\s*(?:월|[./])\s*)?(\d{1,2})\s*일?)?/);
  if(m){
    let y=Number(m[1]||year),month=+m[2],lo=daysTo(y,month,+m[3]);
    if(!m[1]&&lo < -183)lo=daysTo(++y,month,+m[3]);
    let hi=lo;
    if(m[5]){
      let end=Number(m[4]||month);
      if(!m[4]&&+m[5]<+m[3])end++;
      if(end===13&&!m[4])end=1;
      hi=daysTo(y+(end<month?1:0),end,+m[5]);
    }
    return hi>=lo?pack(adjusted(lo),adjusted(hi)):'';
  }
  m=raw.match(/(오늘|내일|모레)/);
  if(m)return pack(adjusted(['오늘','내일','모레'].indexOf(m[1])));
  m=raw.match(/(\d{1,3})\s*일?\s*[-~–—]\s*(\d{1,3})\s*일/);
  if(m)return pack(+m[1],+m[2]);
  m=raw.match(/(?:^\s*|\+\s*)(\d{1,3})\s*일(?:\s*내|\s*이내|\s*후|$)/);
  return m?pack(+m[1]):'';
}
function term(p={},parent={}){
  const at=p.deliveryCollectedAt||p.collectedAt||p.collected_at||parent.deliveryCollectedAt||parent.collectedAt||parent.collected_at;
  const type=p.delivery_type||p.deliveryType||p.searchDeliveryType||p.shipType||p.optionShipType||p.deliveryBadge||p.shippingBadge||parent.delivery_type||parent.deliveryType||parent.searchDeliveryType||parent.shipType||parent.shippingBadge;
  const mall=p.mall_code||p.mallCode||parent.mall_code||parent.mallCode;
  // A legacy range already stored on the record must never be counted twice.
  const keys=['delivery_eta_text','deliveryEtaText','deliveryRangeText','delivery_range_text','optionDeliveryText','deliveryDateText','delivery_date_text','exactDeliveryText','arrival','arrivalText','arrival_text','deliveryText','delivery_text','searchShippingText','shipping_text','shippingText','shipping_message','shippingMessage','eta_text','etaText'];
  const existing=stored(p.delivery_eta_text)||stored(p.deliveryEtaText)||stored(p.deliveryRangeText)||stored(p.delivery_range_text);
  if(existing)return existing;
  for(const key of keys){
    const v=p[key];
    if(!v)continue;
    if(/shipping/i.test(key)&&!/(배송|도착|일|예정|오늘|내일|모레)/.test(v))continue;
    const result=normalize(v,at,type,mall);
    if(result)return result;
    if(/\d+\s*월\s*\d+\s*일/.test(v))return '';
  }
  return '';
}
module.exports={term,stored,normalize};
