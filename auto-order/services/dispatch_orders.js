'use strict';
// Read-only, independent of the current browser's reserved job.
module.exports=async function listOrders(rows,shop,defaultShop,b){
 const page=b.page??1,filter=b.filter||'ALL',query=String(b.query||'').trim();
 if(!Number.isInteger(page)||page<1||page>1000000||query.length>100||
    !['ALL','WAIT','PENDING','ACTIVE','DONE','CS','OTHER'].includes(filter))
  throw Object.assign(new Error('조회 조건을 확인하세요.'),{status:400});
 const orders=await rows(`
 WITH scoped AS (
 SELECT g.order_no,g.ordered_at,g.payment_status,g.total_payment_price,g.order_status,
 CASE WHEN upper(concat_ws(' ',g.customer_status,g.seller_status,g.order_status,g.payment_status)) ~ 'CANCEL|RETURN|REFUND|EXCHANGE'
   OR EXISTS(SELECT FROM gm_auto_order a WHERE a.order_no=g.order_no AND (a.cancel_status<>'NONE' OR a.return_status<>'NONE' OR a.exchange_status<>'NONE')) THEN 'CS'
 WHEN EXISTS(SELECT FROM gm_dispatch_job j WHERE j.order_no=g.order_no AND j.shop=$1 AND j.state IN ('CHECKING','VERIFY')) THEN 'ACTIVE'
 WHEN EXISTS(SELECT FROM gm_auto_order a WHERE a.order_no=g.order_no) AND NOT EXISTS(SELECT FROM gm_auto_order a WHERE a.order_no=g.order_no AND a.order_status<>'ORDERED') THEN 'DONE'
 WHEN upper(trim(coalesce(g.payment_status,''))) NOT IN ('PAID','PAYMENT_COMPLETE','PAYMENT_COMPLETED','COMPLETED','COMPLETE','DONE','SUCCESS','SETTLED') THEN 'WAIT'
 WHEN EXISTS(SELECT FROM gm_auto_order a WHERE a.order_no=g.order_no AND a.process_status='READY' AND a.order_status='NOT_ORDERED') THEN 'PENDING'
 ELSE 'OTHER' END AS stage
 FROM gm_order g LEFT JOIN gm_order_shop_attribution t ON t.order_no=g.order_no
 WHERE coalesce(t.state,'unassigned') IN ('assigned','unassigned')
 AND coalesce(CASE WHEN t.state='assigned' THEN t.shop END,$2)=$1
 AND coalesce(g.order_status,'') NOT IN ('DRAFT','PENDING_DETAIL')
 AND ($3='' OR strpos(lower(g.order_no),lower($3))>0 OR EXISTS(
 SELECT FROM gm_order_item i WHERE i.order_no=g.order_no AND strpos(lower(i.product_name),lower($3))>0))
 ), page AS (
 SELECT *,count(*) OVER() AS total FROM scoped WHERE $4='ALL' OR stage=$4
 ORDER BY ordered_at DESC,order_no DESC LIMIT 25 OFFSET $5
 )
 SELECT p.*, (SELECT json_agg(json_build_object('mall',i.mall_code,'name',i.product_name,'option',i.option_value,'quantity',i.quantity) ORDER BY i.pi_ii_vi)
 FROM gm_order_item i WHERE i.order_no=p.order_no) AS products
 FROM page p ORDER BY p.ordered_at DESC,p.order_no DESC`,[shop,defaultShop,query,filter,(page-1)*25]);
 return {orders,total:Number(orders[0]?.total||0),page};
};
