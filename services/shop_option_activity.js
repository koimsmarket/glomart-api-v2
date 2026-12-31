'use strict';
// Attribute completed cases to the original purchase month. Re-reading never increments counters.
const zero=()=>({cart:0,orders:0,qty:0,cancel:0,cancelQty:0,returned:0,returnedQty:0,exchange:0,exchangeQty:0});
const types={RETURN_COMPLETED:'returned',EXCHANGE_COMPLETED:'exchange',CANCEL_PARTIAL_COMPLETED:'cancel',PARTIAL_CANCEL_COMPLETED:'cancel'};
function quantity(selection,pi){
 try{
  const parts=JSON.parse(selection);
  if(!Array.isArray(parts))return 0;
  const hits=parts.filter(s=>typeof s==='string'&&s.startsWith(pi+':'));
  const n=hits.length===1?Number(hits[0].slice(pi.length+1)):0;
  return Number.isSafeInteger(n)&&n>0?n:0;
 }catch{return 0;}
}
function outcomes(r){
 const out={cancel:0,returned:0,exchange:0};
 const states=[r.customer_status,r.cs_status,r.seller_status,r.order_status].map(s=>String(s||'').toUpperCase());
 const history=[...(r.claims||[])];
 const current=states.find(s=>Object.hasOwn(types,s));
 if(current&&!history.some(h=>h.kind===current&&h.request_key===r.request_key)){
  history.push({kind:current,selection:r.selection});
 }
 for(const h of history){
  const field=types[h.kind];
  if(!field)continue;
  const n=quantity(h.selection,r.pi);
  // A legacy whole-order completion without a selection is safe only on a single line.
  if(n<=r.quantity)out[field]+=n||(!h.selection&&r.lines===1&&field!=='cancel'?r.quantity:0);
 }
 const item=String(r.item_order_status||'').toUpperCase();
 if(['CANCELED','CANCELLED','CANCEL_COMPLETED'].includes(item)||states.some(s=>['CANCELLED','CANCELED','CANCEL_COMPLETED'].includes(s)))out.cancel=r.quantity;
 if(['RETURNED','RETURN_COMPLETED'].includes(item))out.returned=r.quantity;
 if(['EXCHANGED','EXCHANGE_COMPLETED'].includes(item))out.exchange=r.quantity;
 for(const f in out)out[f]=Math.min(out[f],r.quantity);
 return out;
}
function summarize(rows){
 const products=new Map();
 // Query order groups lines from the same order, so one last order key per metric is enough.
 for(const row of rows){
  const mall=row.mall;
  const pi=row.pi.startsWith(mall+'_')?row.pi.slice(mall.length+1):row.pi;
  const pid=/^\d+_\d+_\d+$/.test(pi)?pi.split('_')[0]:pi;
  const key=JSON.stringify([mall,pid]);
  if(!products.has(key))products.set(key,{mall,pid,options:new Map(),...zero(),last:{}});
  const p=products.get(key);
  if(!p.options.has(pi))p.options.set(pi,{pi,...zero()});
  const o=p.options.get(pi);
  o.title=row.title||o.title||pi;o.label=row.label||o.label||'';
  if(!row.order_no){o.cart+=Number(row.adds);p.cart+=Number(row.adds);continue;}
  function count(field,unit,n){
   if(!n)return;
   p[unit]+=n;o[unit]+=n;o[field]++;
   if(p.last[field]!==row.order_no){p[field]++;p.last[field]=row.order_no;}
  }
  count('orders','qty',row.quantity);
  for(const [f,n] of Object.entries(outcomes(row)))count(f,f+'Qty',n);
 }
 return [...products.values()].map(({last,options,...p})=>({...p,options:[...options.values()].sort((a,b)=>b.qty-a.qty||b.cart-a.cart||a.pi.localeCompare(b.pi))}))
 .sort((a,b)=>b.orders-a.orders||b.cart-a.cart||a.pid.localeCompare(b.pid));
}
async function report(db,member,shop,month,page=1,pids=undefined){
 if(!member||!/^AG\d{6,16}$/.test(shop)||typeof month!=='string'||!/^20\d\d-(0[1-9]|1[0-2])$/.test(month)||!Number.isSafeInteger(page)||page<1||page>1000000)return null;
 if(pids!==undefined&&(!Array.isArray(pids)||!pids.length||pids.length>30||pids.some(id=>typeof id!=='string'||!/^\d{5,20}$/.test(id))))return null;
 const args=[member,shop,month+'-01'];
 // Rank products in PostgreSQL. Load option rows and claim history only for this page.
 const {rows}=await db.query(`WITH scoped AS (
 SELECT o.order_no FROM gm_order_shop_attribution a JOIN gm_order o ON o.order_no=a.order_no AND o.member_id=a.buyer
 WHERE a.state='assigned' AND a.seller_id=$1 AND a.shop=$2
 AND a.captured_at>=($3::date::timestamp AT TIME ZONE 'Asia/Seoul')
 AND a.captured_at<(($3::date+interval '1 month') AT TIME ZONE 'Asia/Seoul')
 AND lower(o.payment_status) IN ('paid','overpaid','refunded','partially_refunded')),
 activity AS (
 SELECT s.order_no,coalesce(nullif(i.source_mall,''),i.mall_code) mall,i.pi_ii_vi pi,0::bigint adds,
 count(*) OVER(PARTITION BY s.order_no)::int AS lines
 FROM scoped s JOIN gm_order_item i USING(order_no)
 UNION ALL SELECT null,c.mall,c.pi,c.adds,0 FROM gm_shop_cart_month c
 WHERE c.seller_id=$1 AND c.shop=$2 AND c.month=$3::date),
 keyed AS (
 SELECT *,CASE WHEN left(pi,length(mall)+1)=mall||'_' THEN substr(pi,length(mall)+2) ELSE pi END option_key FROM activity),
 grouped AS (
 SELECT *,CASE WHEN option_key ~ '^[0-9]+_[0-9]+_[0-9]+$' THEN split_part(option_key,'_',1) ELSE option_key END pid FROM keyed),
 visible AS (
 SELECT mall,pid,count(*) OVER()::int total FROM grouped WHERE ($5::text[] IS NULL OR (mall='CPKR' AND pid=ANY($5::text[]))) GROUP BY mall,pid
 ORDER BY count(DISTINCT order_no) DESC,sum(adds) DESC,pid,mall LIMIT 30 OFFSET $4)
 SELECT g.order_no,g.mall,g.pi,g.adds,g.lines,v.total,o.order_status,o.seller_status,o.customer_status,o.cs_status,
 coalesce(o.cs_requested_at::text,'legacy') request_key,
 CASE WHEN strpos(o.cs_reason_text,'[GM_CS_SELECTED_ITEMS_V001] ')>0 THEN split_part(o.cs_reason_text,'[GM_CS_SELECTED_ITEMS_V001] ',2) END selection,
 (SELECT jsonb_agg(to_jsonb(h)-'order_no') FROM gm_shop_closed_claim h WHERE h.order_no=g.order_no) claims,
 coalesce(i.product_name,p.product_name) title,concat_ws(' ',i.option_name,i.option_value) label,
 i.quantity,i.item_order_status
 FROM visible v JOIN grouped g USING(mall,pid)
 LEFT JOIN gm_order o ON o.order_no=g.order_no
 LEFT JOIN gm_order_item i ON i.order_no=g.order_no AND i.pi_ii_vi=g.pi
 LEFT JOIN gm_product p ON g.order_no IS NULL AND p.product_uid=g.mall||'_'||g.option_key
 ORDER BY g.order_no,g.pi`,[...args,(page-1)*30,pids??null]);
 const visible=summarize(rows);
 const pinned=await db.query(`SELECT p.product_id,d.product_uid,d.section FROM gm_main_display d JOIN gm_product p USING(product_uid)
 WHERE d.shop=$1 AND d.market='' AND d.enabled AND d.starts_at<=now() AND (d.ends_at IS NULL OR d.ends_at>now())
 AND p.mall_code='CPKR'`,[shop]);
 for(const p of visible)if(p.mall==='CPKR')p.pin=pinned.rows.find(r=>r.product_id===p.pid);
 return {month,page,total:rows[0]?.total||0,products:visible};
}
module.exports={report,summarize};
