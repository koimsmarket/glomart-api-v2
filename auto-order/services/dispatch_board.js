'use strict';
const {check}=require('./manual_dispatch');
module.exports=async function board(db,member,b){
 const {period='today',state='pending',page=1,q='',month='',section='period',shop=''}=b;
 check(['today','yesterday','week','month'].includes(period)&&['pending','done','all'].includes(state)&&
  ['period','earlier','cancel'].includes(section)&&Number.isInteger(page)&&page>=1&&page<=100000&&
  typeof q==='string'&&q.length<=80&&typeof shop==='string'&&shop.length<=24&&
  (period!=='month'||typeof month==='string'&&/^20\d\d-(0[1-9]|1[012])$/.test(month)),'조회 조건을 확인하세요.',400);
 const hq=!member,owner=!!member&&(member.kind==='BUSINESS'||member.shop==='AG000001'&&member.member_id==='derzon');
 const {rows:[cfg]}=await db.query("SELECT parents,enabled,to_char(now() AT TIME ZONE 'Asia/Seoul','YYYY-MM-DD') today FROM gm_dispatch_policy WHERE singleton");
 const allowed=hq?null:owner?[member.shop,...Object.keys(cfg.parents).filter(x=>cfg.parents[x]===member.shop)]:[];
 const staff=owner||hq?null:member.member_id;
 const data=(await db.query(`
 WITH base AS (
 SELECT a.auto_order_no,a.order_no,a.mall_code,g.seller_status,g.shipping_status,
 (SELECT l.details FROM gm_dispatch_log l WHERE l.action='shipment' AND l.details->>'job'=j.id::text AND l.details->>'order'=g.order_no ORDER BY l.id DESC LIMIT 1) shipment,coalesce(g.ordered_at::date,a.ordered_at) order_day,
 to_char(coalesce(g.ordered_at,a.ordered_at::timestamp),'YYYY-MM-DD HH24:MI:SS') ordered,
 coalesce(t.shop,'AG000001') sales,coalesce(j.shop,d.shop) assigned,
 coalesce(j.member_id,d.member_id,w.admin_id) operator,r.payer_shop payer,
 EXISTS(SELECT 1 FROM gm_dispatch_grant h WHERE h.member_id=coalesce(j.member_id,d.member_id,w.admin_id) AND h.kind='HQ') manager,
 a.actual_payment_amount amount,j.cost,coalesce(j.vendor_no,nullif(trim(a.mall_order_no),'')) vendor,
 j.state job,w.work_status work,x.held,
 CASE WHEN x.held OR x.note LIKE '보류%' THEN coalesce(nullif(left(x.note,120),''),CASE WHEN x.job_id IS NOT NULL THEN '이전 발주 작업 이력 확인 필요' WHEN d.member_id IS NULL THEN '담당자 지정 필요' ELSE '실행기 재개 조건 확인 대기' END) END hold_reason,(j.state='CHECKING' AND x.job_id IS DISTINCT FROM j.id) manual_check,x.note like '결제 대기%' waiting,
 (coalesce(j.state='DONE',false) OR nullif(trim(a.mall_order_no),'') IS NOT NULL OR a.order_status='ORDERED') done,
 upper(trim(coalesce(g.payment_status,''))) IN ('PAID','PAYMENT_COMPLETE','PAYMENT_COMPLETED','COMPLETED','COMPLETE','DONE','SUCCESS','SETTLED') paid,
 upper(concat_ws(' ',g.customer_status,g.order_status,g.seller_status,g.payment_status,a.order_status,w.work_status))
 ~ 'CANCEL(LED|ED|_COMPLETED|_DONE)|REFUND(ED|_COMPLETED)|RETURN_COMPLETED|EXCHANGE_COMPLETED' OR
 upper(a.cancel_status) IN ('COMPLETE','COMPLETED','DONE','CANCELLED','CANCELED') closed,
 upper(coalesce(g.customer_status,'')) IN ('CANCEL_REQUESTED','CANCEL_PROCESSING','CANCEL_PARTIAL_REQUESTED','CANCEL_PARTIAL_PROCESSING')
 OR upper(a.cancel_status) IN ('REQUESTED','REQUEST','PENDING','PROCESSING','CANCEL_REQUESTED','CANCEL_PROCESSING') requested
 FROM gm_auto_order a JOIN gm_order g USING(order_no)
 LEFT JOIN gm_order_shop_attribution t USING(order_no)
 LEFT JOIN LATERAL (SELECT * FROM gm_auto_order_work v WHERE v.auto_order_no=a.auto_order_no AND v.work_type='ORDER' ORDER BY v.work_id DESC LIMIT 1) w ON true
 LEFT JOIN gm_dispatch_assignment d ON d.work_id=w.work_id
 LEFT JOIN gm_dispatch_job j ON j.work_id=w.work_id AND j.state<>'RELEASED'
 LEFT JOIN gm_dispatch_result r ON r.job_id=j.id LEFT JOIN gm_dispatch_auto x ON x.work_id=w.work_id
 WHERE coalesce(g.order_status,'') NOT IN ('DRAFT','PENDING_DETAIL')
 AND ($1::text[] IS NULL OR coalesce(t.shop,'AG000001')=ANY($1) OR coalesce(j.shop,d.shop)=ANY($1)
  OR (coalesce(j.member_id,d.member_id)=$2 AND coalesce(j.shop,d.shop)=$3))
 ), scoped AS (
 SELECT *,paid AND NOT done AND NOT closed AND NOT requested AS pending,requested AND NOT closed AS cancel,
 CASE $4 WHEN 'today' THEN order_day=$5::date WHEN 'yesterday' THEN order_day=$5::date-1
 WHEN 'week' THEN order_day BETWEEN $5::date-6 AND $5::date ELSE order_day>=$6::date AND order_day<$6::date+interval '1 month' END in_period
 FROM base WHERE ($7='' OR sales=$7 OR assigned=$7)
 AND ($8='' OR strpos(lower(concat_ws(' ',order_no,auto_order_no,vendor,sales,assigned,operator,mall_code)),lower($8))>0)
 ), filtered AS (
 SELECT * FROM scoped WHERE CASE $9 WHEN 'earlier' THEN pending AND order_day<$5::date
 WHEN 'cancel' THEN cancel ELSE in_period AND ($10='all' OR ($10='pending' AND pending) OR ($10='done' AND done AND NOT closed)) END
 ), page_rows AS (
 SELECT * FROM filtered ORDER BY ordered,auto_order_no LIMIT 50 OFFSET $11
 )
 SELECT count(*) FILTER(WHERE in_period) total,count(*) FILTER(WHERE in_period AND pending) pending,
 count(*) FILTER(WHERE in_period AND done AND NOT closed) done,
 count(*) FILTER(WHERE pending AND order_day<$5::date) earlier,count(*) FILTER(WHERE cancel) cancel,
 (SELECT count(*) FROM filtered) matches,
 (SELECT array_agg(distinct sales) FROM base) shops,
 (SELECT json_agg(z ORDER BY z.ordered,z.auto_order_no) FROM (
 SELECT p.*, (SELECT json_agg(json_build_array(i.product_name,i.option_value,i.quantity) ORDER BY i.auto_order_item_id)
 FROM gm_auto_order_item i WHERE i.auto_order_no=p.auto_order_no) items
 FROM page_rows p) z) orders FROM scoped`,
 [allowed,staff,member?.shop||null,period,cfg.today,period==='month'?month+'-01':cfg.today,shop,q.trim(),section,state,(page-1)*50])).rows[0];
 const people=(await db.query(`
 SELECT g.shop,g.member_id,g.kind,p.mall,p.id profile,
 EXISTS(SELECT 1 FROM gm_dispatch_session s WHERE s.member_id=g.member_id AND s.grant_version=g.changed_at
 AND (p.id IS NULL OR s.browser_hash=p.browser_hash)) logged,
 EXISTS(SELECT 1 FROM gm_dispatch_session s WHERE s.member_id=g.member_id AND s.grant_version=g.changed_at
 AND (p.id IS NULL OR s.browser_hash=p.browser_hash) AND s.digest=ANY($4::text[])) connected,
 coalesce(l.seen>now()-interval '90 seconds' AND l.grant_version=g.changed_at,false) online,
 to_char(l.seen AT TIME ZONE 'Asia/Seoul','MM-DD HH24:MI:SS') seen
 FROM gm_dispatch_grant g LEFT JOIN gm_dispatch_profile p ON p.member_id=g.member_id AND p.enabled AND p.shop=g.shop
 LEFT JOIN gm_dispatch_presence l ON l.profile_id=p.id
 WHERE g.enabled AND ($1::text[] IS NULL OR g.shop=ANY($1) OR (g.member_id=$2 AND g.shop=$3))
 ORDER BY g.shop,g.member_id,p.id`,[allowed,staff,member?.shop||null,require('./dispatch_live').connections()])).rows;
 for(const item of [...people,...(data.orders||[])])item.parent=cfg.parents[item.sales||item.shop]||null;
 return {...data,shops:data.shops||[],today:cfg.today,scope:hq?'본사 전체':owner?member.shop+' · 본인 및 하위샵':member.member_id+' · 담당 주문',people,enabled:cfg.enabled};
};
