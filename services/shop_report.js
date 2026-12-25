'use strict';
const {stage}=require('./shop_sales_summary');
const {sellerShare}=require('../public/builder/GM_COMMISSION_DRAFT');
async function report(db,member,shop,day){
 if(!member||!/^AG\d{6,16}$/.test(shop)||typeof day!=='string'||!/^20\d\d-\d\d-\d\d$/.test(day)
  ||!Number.isFinite(Date.parse(day))||new Date(day).toISOString().slice(0,10)!==day)return null;
 const {rows}=await db.query(`SELECT a.order_no,a.split_dispatch,coalesce(a.seller_id=$1 AND a.shop=$2 AND a.state='assigned',false) AS sold_here,(f.payer_id=$1 AND f.payer_shop=$2) AS funded_here,a.rates,o.order_status,o.payment_status,o.shipping_status,o.seller_status,
 o.customer_status,o.cs_status,o.cancel_status,o.purchase_confirmed_yn,o.total_product_price,o.point_used_amount,
 (SELECT t.seller_kind FROM gm_shop_seller_terms t WHERE t.shop=a.shop AND t.seller_id=a.seller_id
 AND t.effective_at<=a.captured_at ORDER BY effective_at DESC LIMIT 1) seller_kind,
 i.pi_ii_vi,i.product_amount,i.item_order_status,i.item_shipping_status
 FROM gm_order_shop_attribution a JOIN gm_order o ON o.order_no=a.order_no AND o.member_id=a.buyer
 LEFT JOIN gm_order_item i ON i.order_no=o.order_no
 LEFT JOIN gm_dispatch_fee_line f ON f.order_no=i.order_no AND f.line_id=i.pi_ii_vi
 WHERE ((a.state='assigned' AND a.seller_id=$1 AND a.shop=$2) OR (a.split_dispatch AND EXISTS(SELECT FROM gm_dispatch_fee_line x WHERE x.order_no=a.order_no AND x.payer_id=$1 AND x.payer_shop=$2)))
 AND a.captured_at>=($3::date::timestamp AT TIME ZONE 'Asia/Seoul')
 AND a.captured_at<(($3::date+1)::timestamp AT TIME ZONE 'Asia/Seoul')
 ORDER BY a.order_no,i.pi_ii_vi`,[member,shop,day]);
 const groups=new Map();
 for(const row of rows){
  if(!groups.has(row.order_no))groups.set(row.order_no,[]);
  groups.get(row.order_no).push(row);
 }
 const totals={};
 for(const s of ['ordered','shipping','confirmed','held','excluded'])totals[s]={lines:0,sales:0,margin:0,unclassified:0};
 for(const lines of groups.values()){
  const first=lines[0],gross=Number(first.total_product_price),used=Number(first.point_used_amount||0);
  if(!Number.isSafeInteger(gross)||gross<=0||!Number.isSafeInteger(used)||used<0||used>gross||
    lines.some(x=>!x.pi_ii_vi||x.product_amount==null||!Number.isSafeInteger(+x.product_amount)||+x.product_amount<0)||
    lines.reduce((sum,x)=>sum+Number(x.product_amount),0)!==gross){
   totals.held.lines+=lines.length;continue;
  }
  // Allocate points deterministically across the original lines before excluding refunds.
  let sum=0,allocated=0;
  for(const line of lines){
   sum+=Number(line.product_amount);
   const cumulative=Number(BigInt(sum)*BigInt(gross-used)/BigInt(gross));
   const net=cumulative-allocated;allocated=cumulative;
   if(!line.sold_here&&!line.funded_here)continue;
   const state=stage(line),bucket=totals[state];bucket.lines++;
   if(state==='excluded')continue;
   if(line.sold_here)bucket.sales+=net;
   if(state==='held')continue;
   if(!line.rates||line.sold_here&&!line.seller_kind){bucket.unclassified++;continue;}
   const rates=JSON.parse(line.rates);
   if(line.sold_here)bucket.margin+=sellerShare(rates,net,line.split_dispatch?'individual':line.seller_kind,false).margin;
   if(line.split_dispatch&&line.funded_here){
    const fee=Math.floor(net*(Math.round(+rates.business*100)-Math.round(+rates.individual*100))/10000);
    if(fee<0)throw Error('invalid dispatch rate');
    bucket.margin+=fee;
    bucket.dispatch=(bucket.dispatch||0)+fee;
   }
  }
 }
 return {day,totals};
}
async function contact(db,member,order){
 if(!member||typeof order!=='string'||!order||order.length>128)return null;
 const r=await db.query(`SELECT a.shop,a.seller_id FROM gm_order_shop_attribution a
 JOIN gm_order o ON o.order_no=a.order_no AND o.member_id=a.buyer
 WHERE a.buyer=$1 AND a.order_no=$2 AND a.state='assigned' AND lower(a.seller_id)<>lower(a.buyer)`,[member,order]);
 return r.rows[0]||null;
}
module.exports={report,contact};
