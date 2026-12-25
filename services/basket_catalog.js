'use strict';
const DAY=24*60*60*1000;
// No product query here. Only a confirmed live detail refresh can extend a cart row.
function stamp(rows,now=Date.now()){
  for(const r of rows){
    if(!['CPKR','ALKR'].includes(r.mall_code))continue;
    const at=new Date(r.detail_verified_at||r.added_at||NaN).getTime();
    const remaining=at+DAY-now;
    r.catalog_status=Number.isFinite(at)&&at<=now&&remaining>0&&Number(r.amount)>0?'available':'expired';
    r.cart_valid_ms=r.catalog_status==='available'?remaining:0;
  }
}
function matches(rows,expected){
  return Array.isArray(expected)&&rows.length===expected.length&&rows.every(r=>{
    const e=expected.find(x=>x&&x.key===r.cart_item_key);
    return e&&e.sku===r.pi_ii_vi&&e.mall===r.mall_code&&Number(e.amount)===Number(r.amount)
      &&(!r.catalog_status||r.catalog_status==='available');
  });
}
function liveStart(body,now=Date.now()){
  if(body.source!=='gm_detail'||typeof body.cart_detail_started!=='string')return null;
  const t=Date.parse(body.cart_detail_started);
  return Number.isFinite(t)&&t<=now&&now-t<=3600000?new Date(t):null;
}
module.exports={stamp,matches,liveStart};
