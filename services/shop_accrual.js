'use strict';
const {validate}=require('../public/builder/GM_COMMISSION_DRAFT');
const {stage}=require('./shop_sales_summary');
// Called by settlement preparation with a transaction client. No balance changes.
// A verified SmartFit origin must be supplied separately from the checkout payload.
async function prepareOrder(db,order,verifiedFit){
 if(!(verifiedFit instanceof Map))throw Error('SmartFit origin review missing');
 const {rows}=await db.query(`SELECT a.split_dispatch,f.payer_id,a.seller_id,a.shop,a.rates,a.referrers,a.state,a.captured_at,
  o.payment_status,o.order_status,o.cancel_status,o.cs_status,o.customer_status,o.seller_status,o.shipping_status,
  o.purchase_confirmed_yn,o.total_product_price,o.point_used_amount,
  to_char(o.purchase_confirmed_at,'YYYY-MM-01') AS period,
  i.pi_ii_vi,i.product_amount,i.item_order_status,i.item_shipping_status,
  (SELECT seller_kind FROM gm_shop_seller_terms t WHERE t.shop=a.shop AND t.seller_id=a.seller_id
     AND t.effective_at<=a.captured_at ORDER BY effective_at DESC LIMIT 1) AS kind
  FROM gm_order_shop_attribution a JOIN gm_order o ON o.order_no=a.order_no AND o.member_id=a.buyer
  JOIN gm_order_item i ON i.order_no=a.order_no LEFT JOIN gm_dispatch_fee_line f ON f.order_no=i.order_no AND f.line_id=i.pi_ii_vi WHERE a.order_no=$1 ORDER BY i.pi_ii_vi FOR UPDATE OF o,i,a`,[order]);
 for(const [key,template] of verifiedFit)if(!template||!rows.some(r=>r.pi_ii_vi===key))throw Error('unknown SmartFit line');
 const first=rows[0];
 if(!first||!first.period||first.state==='pending'||first.state==='assigned'&&!first.kind||
   !Array.isArray(first.referrers)||first.referrers.length>5)throw Error('order terms pending');
 const rates=validate(JSON.parse(first.rates)),gross=+first.total_product_price,used=Number(first.point_used_amount??0);
 if(!Number.isSafeInteger(gross)||gross<=0||!Number.isSafeInteger(used)||used<0||used>gross||
    rows.some(r=>r.product_amount==null||!Number.isSafeInteger(+r.product_amount)||+r.product_amount<0)||
    rows.reduce((s,r)=>s+Number(r.product_amount),0)!==gross)throw Error('invalid amounts');
 const entries=[];
 let running=0,allocated=0;
 for(const r of rows){
  running+=Number(r.product_amount);
  const cumulative=Number(BigInt(running)*BigInt(gross-used)/BigInt(gross));
  const net=cumulative-allocated;allocated=cumulative;
  if(stage(r)==='excluded')continue;
  if(stage(r)!=='confirmed')throw Error('order not confirmed');
  function add(kind,payee,rate){
   const amount=Number(BigInt(net)*BigInt(Math.round(Number(rates[rate])*100))/10000n);
   if(amount)entries.push([order,r.pi_ii_vi,kind,payee,amount,r.period]);
  }
  if(r.state==='assigned')add('margin',r.seller_id,r.split_dispatch?'individual':r.kind);
  if(r.split_dispatch&&r.payer_id){
   const full=BigInt(Math.round(Number(rates.business)*100)),base=BigInt(Math.round(Number(rates.individual)*100));
   if(full<base)throw Error('invalid dispatch rate');
   const fee=Number(BigInt(net)*(full-base)/10000n);
   if(fee)entries.push([order,r.pi_ii_vi,'dispatch',r.payer_id,fee,r.period]);
  }
  r.referrers.forEach((id,index)=>add('step'+(index+1),id,'step'+(index+1)));
  const fit=verifiedFit.get(r.pi_ii_vi);
  if(fit){
   const proof=await db.query(`SELECT t.creator_member_id FROM gm_smartfit_template t
    JOIN gm_smartfit_item i ON i.template_id=t.template_id
    JOIN gm_order o ON o.order_no=i.creator_purchase_order_no AND o.member_id=t.creator_member_id
    WHERE t.template_id=$1 AND i.pi_ii_vi=$2 AND i.creator_purchase_confirmed_yn='Y'
     AND i.creator_purchase_confirmed_at<=$3 AND o.purchase_confirmed_yn='Y'
     AND upper(o.payment_status) IN ('PAID','OVERPAID')
     AND upper(coalesce(o.cancel_status,'')) IN ('','NONE','N') LIMIT 1`,[fit,r.pi_ii_vi,r.captured_at]);
   if(!proof.rows.length)throw Error('unverified SmartFit purchase');
   add('smartfit',proof.rows[0].creator_member_id,'smartfit');
  }
 }
 const past=(await db.query('SELECT line_id,kind,recipient,amount,earned_month::text AS period FROM gm_shop_commission_line WHERE order_no=$1',[order])).rows;
 if(past.length){
  if(past.some(p=>!entries.some(e=>e[1]===p.line_id&&e[2]===p.kind&&e[3]===p.recipient&&e[4]===Number(p.amount)&&e[5]===p.period)))throw Error('commission reconciliation required');
  const extra=entries.filter(e=>!past.some(p=>p.line_id===e[1]&&p.kind===e[2]));
  if(extra.some(e=>e[2]!=='dispatch'))throw Error('commission reconciliation required');
  entries.splice(0,entries.length,...extra);
 }
 for(const e of entries)await db.query('INSERT INTO gm_shop_commission_line(order_no,line_id,kind,recipient,amount,earned_month) VALUES($1,$2,$3,$4,$5,$6)',e);
 return entries.length;
}
module.exports={prepareOrder};
