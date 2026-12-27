'use strict';
const {landing}=require('../../services/product/landing');

// Resolve an old missing link without rewriting the order or substituting a sibling pack.
module.exports=async function dispatchLink(db,order,item){
 if(!item||String(item.product_url||'').trim())return;
 const sku=String(item.pi_ii_vi||'').replace(/^CPKR_/,'');
 if(!/^\d+_\d+_\d+$/.test(sku))return;
 const [pid,iid,vid]=sku.split('_');
 function exact(raw){
  const link=landing(raw);
  return link&&link.pid===pid&&link.iid===iid&&link.vid===vid&&
   new URL(link.value).origin==='https://www.coupang.com'?link.value:'';
 }
 const options=(await db.query(`SELECT product_url,active_yn,soldout_yn,sale_status
   FROM gm_product_option WHERE mall_code='CPKR' AND product_id=$1 AND item_id=$2 AND vendor_item_id=$3 LIMIT 2`,[pid,iid,vid])).rows;
 if(options.length>1)return false;
 const option=options[0];
 if(option&&((option.active_yn??'Y')!=='Y'||option.soldout_yn==='Y'||String(option.sale_status).toLowerCase()!=='active'))return false;
 const snapshots=(await db.query(`SELECT e.details->'payload'->'items' AS items
   FROM gm_purchase_saga s JOIN gm_order g ON g.order_no=s.order_no AND g.member_id=s.member_id
   JOIN gm_purchase_saga_event e ON e.tx_id=s.tx_id
   WHERE s.order_no=$1 AND e.event_key='RECOVERY_SNAPSHOT' AND e.result='COMMITTED'
   AND e.details->'payload'->>'order_no'=g.order_no AND e.details->'payload'->>'member_id'=g.member_id LIMIT 2`,[order])).rows;
 if(snapshots.length===1&&Array.isArray(snapshots[0].items)){
  const matches=snapshots[0].items.filter(x=>x?.mall_code==='CPKR'&&String(x.pi_ii_vi).replace(/^CPKR_/,'')===sku&&Number(x.quantity)===Number(item.quantity));
  if(matches.length===1){
   const src=matches[0];
   const url=[src.product_url,src.productUrl,src.pageUrl,src.source_url,src.sourceUrl,src.detailHref,src.url].map(exact).find(Boolean);
   if(url){item.product_url=url;return;}
  }
 }
 const link=exact(option?.product_url);
 if(link){item.product_url=link;return;}
 const products=(await db.query(`SELECT product_url FROM gm_product WHERE mall_code='CPKR'
  AND product_id=$1 AND item_id=$2 AND vendor_item_id=$3 LIMIT 2`,[pid,iid,vid])).rows;
 if(products.length===1)item.product_url=exact(products[0].product_url);
};
