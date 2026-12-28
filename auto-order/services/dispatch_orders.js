'use strict';
// Scope before searching, counting or paging. Never expose other suppliers' items.
module.exports=async function listOrders(rows,shop,id,b,db){
 const page=b.page??1,filter=b.filter||'ALL',query=String(b.query||'').trim();
 if(!Number.isInteger(page)||page<1||page>1000000||query.length>100||
    !['ALL','WAIT','PENDING','ACTIVE','DONE','CS','OTHER'].includes(filter))
  throw Object.assign(new Error('조회 조건을 확인하세요.'),{status:400});
 const orders=await rows(`
 WITH scoped AS (
 SELECT g.order_no,g.ordered_at,g.payment_status,a.actual_payment_amount AS total_payment_price,
 coalesce(j.member_id,d.member_id) operator_id,coalesce(j.shop,d.shop) assigned_shop,
 r.payer_shop,r.confirmed_at,coalesce(r.sales_shop,t.shop) sales_shop,
 g.order_status,a.mall_code,a.auto_order_no,a.mall_order_no,
 CASE WHEN j.state='DONE' AND j.mall='CPKR' THEN (
  SELECT l.details->>'arrival' FROM gm_dispatch_log l WHERE l.action IN ('receipt','shipment') AND nullif(l.details->>'arrival','') IS NOT NULL
   AND l.details->>'job'=j.id::text AND l.details->>'vendor'=j.vendor_no
   AND l.details->>'order'=g.order_no ORDER BY l.id DESC LIMIT 1
 ) END AS expected_arrival,
 CASE WHEN upper(concat_ws(' ',g.customer_status,g.seller_status,g.order_status,g.payment_status)) ~ 'CANCEL|RETURN|REFUND|EXCHANGE'
   OR a.cancel_status<>'NONE' OR a.return_status<>'NONE' OR a.exchange_status<>'NONE' THEN 'CS'
 WHEN j.state IN ('CHECKING','VERIFY') THEN 'ACTIVE'
 WHEN j.state='DONE' THEN 'DONE'
 WHEN EXISTS(SELECT FROM gm_dispatch_auto x WHERE x.work_id=w.work_id AND x.held AND x.job_id IS NULL AND x.quote IS NOT NULL) THEN 'OTHER'
 WHEN upper(trim(coalesce(g.payment_status,''))) NOT IN ('PAID','PAYMENT_COMPLETE','PAYMENT_COMPLETED','COMPLETED','COMPLETE','DONE','SUCCESS','SETTLED') THEN 'WAIT'
 WHEN w.work_status='READY' AND a.process_status='READY' AND a.order_status='NOT_ORDERED' THEN 'PENDING'
 ELSE 'OTHER' END AS stage
 FROM gm_auto_order_work w JOIN gm_auto_order a USING(auto_order_no)
 JOIN gm_order g ON g.order_no=a.order_no
 LEFT JOIN gm_dispatch_assignment d ON d.work_id=w.work_id
 LEFT JOIN gm_dispatch_job j ON j.work_id=w.work_id AND j.state<>'RELEASED'
 LEFT JOIN gm_dispatch_result r ON r.job_id=j.id
 LEFT JOIN gm_order_shop_attribution t ON t.order_no=g.order_no
 WHERE w.work_type='ORDER' AND ((j.member_id=$2 AND j.shop=$1)
 OR (j.id IS NULL AND d.member_id=$2 AND d.shop=$1 AND w.admin_id=$2))
 AND coalesce(g.order_status,'') NOT IN ('DRAFT','PENDING_DETAIL')
 AND ($3='' OR strpos(lower(g.order_no),lower($3))>0 OR EXISTS(
 SELECT FROM gm_auto_order_item i WHERE i.auto_order_no=a.auto_order_no AND strpos(lower(i.product_name),lower($3))>0))
 ), page AS (
 SELECT *,count(*) OVER() AS total FROM scoped WHERE $4='ALL' OR stage=$4
 ORDER BY ordered_at DESC,auto_order_no DESC LIMIT 25 OFFSET $5
 )
 SELECT p.*, (SELECT json_agg(json_build_object('mall',i.mall_code,'name',i.product_name,'option',i.option_value,'quantity',i.quantity,'pi_ii_vi',i.pi_ii_vi) ORDER BY i.pi_ii_vi)
 FROM gm_auto_order_item i WHERE i.auto_order_no=p.auto_order_no) AS products
 FROM page p ORDER BY p.ordered_at DESC,p.auto_order_no DESC`,[shop,id,query,filter,(page-1)*25]);
 if(b.runnerLinks===true&&query&&['PENDING','ACTIVE'].includes(filter)){
  for(const order of orders)if(order.order_no===query&&order.mall_code==='CPKR'&&order.products?.length>1)
   await require('./dispatch_multi_links')(db,order);
 }
 return {orders,total:Number(orders[0]?.total||0),page};
};
