'use strict';
const {landing}=require('../../services/product/landing');
const recover=require('./dispatch_link');

// Only for one already scoped multi-item order. Do not send search URLs on list/poll.
module.exports=async function attachLinks(db,order){
 const {rows}=await db.query(`SELECT i.pi_ii_vi, to_jsonb(i)->>'product_url' AS dispatch_url,
  (SELECT CASE WHEN count(*)=1 THEN min(o.product_url) END FROM gm_order_item o
   WHERE o.order_no=i.order_no AND o.mall_code=i.mall_code AND o.pi_ii_vi=i.pi_ii_vi) AS original_url
  FROM gm_auto_order_item i WHERE i.order_no=$1 AND i.auto_order_no=$2 AND i.mall_code='CPKR'`,
 [order.order_no,order.auto_order_no]);
 const check=ok=>{if(!ok)throw Object.assign(Error('다품목 주문의 원본 링크 또는 판매 옵션을 확인하세요.'),{status:409});};
 check(rows.length===order.products.length);
 for(const item of order.products){
  const matches=rows.filter(r=>r.pi_ii_vi===item.pi_ii_vi);
  check(matches.length===1);
  const {original_url,dispatch_url}=matches[0];
  const sku=String(item.pi_ii_vi).replace(/^CPKR_/,'');
  check(/^\d+_\d+_\d+$/.test(sku));
  const [pid,,vid]=sku.split('_');
  const links=[original_url,dispatch_url].filter(x=>x?.trim()).map(landing);
  const valid=x=>x&&x.pid===pid&&(x.vid===vid||x.context)&&new URL(x.value).origin==='https://www.coupang.com'&&new URL(x.value).pathname.startsWith('/vp/products/');
  const saved=links.find(x=>valid(x)&&x.context)||links.find(valid);
  check(!links.length||saved);
  if(saved){
   item.product_url=saved.value;
   item.entry_only=saved.vid!==vid;
   item.link_source='order';
   continue;
  }
  check(await recover(db,order.order_no,item)!==false);
  item.link_source=item.product_url?'recovered':'fallback';
 }
};
