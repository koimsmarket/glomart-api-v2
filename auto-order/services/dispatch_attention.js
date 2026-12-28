'use strict';
// Same visibility rule as the shop's order list. Never return addresses or credentials.
module.exports=async function attention(pool,member=null){
 const {rows}=await pool.query(`
 WITH issues AS (
 SELECT a.order_no, CASE
 WHEN upper(g.customer_status) IN ('CANCEL_REQUESTED','CANCEL_PARTIAL_REQUESTED','CANCEL_PROCESSING')
 THEN CASE WHEN nullif(trim(a.mall_order_no),'') IS NOT NULL
 THEN '공급처 취소 확인 필요 · 환불 보류' ELSE '취소 접수 · 발주 진행 여부 확인 필요' END
 WHEN x.held AND x.quote>a.actual_payment_amount AND x.note LIKE '발주 중지 · 주문 금액%' THEN
 '발주 중단 · 가격 초과 '||x.quote::text||'원 / 주문 '||a.actual_payment_amount::text||'원 · '||
 coalesce((SELECT CASE l.action WHEN 'price_push_sent' THEN '취소 안내 푸시 발송 완료'
 WHEN 'price_push_pending' THEN '취소 안내 푸시 대기' WHEN 'price_push_failed' THEN '취소 안내 푸시 실패'
 ELSE '취소 안내 푸시 미발송' END FROM gm_dispatch_log l WHERE l.details->>'order'=a.order_no
 AND l.action IN ('price_push_sent','price_push_pending','price_push_failed','price_push_skipped') ORDER BY l.id DESC LIMIT 1),'푸시 이력 없음')
 WHEN j.state='VERIFY' THEN '결제 결과 확인 필요 · 재결제 금지'
 WHEN j.state='CHECKING' AND x.note LIKE '결제 대기%' THEN '결제 대기 · 주문서 확인 필요'
 WHEN j.state='CHECKING' AND x.job_id IS DISTINCT FROM j.id THEN '수동 확인 대기 · 기존 주문서 보호 중'
 WHEN j.state='CHECKING' AND (x.held OR x.note LIKE '보류%') THEN '발주 중단 · '||left(coalesce(x.note,'상품 확인 필요'),100)
 WHEN j.state='CHECKING' AND j.changed_at<now()-interval '2 minutes' THEN '상품 확인 지연 · 진행 상태 확인 필요'
 WHEN w.work_status='FAILED' THEN '발주 실패 · 처리 기록 확인 필요'
 WHEN w.work_status='READY' AND x.held AND x.note='주문서 준비 중 · 결제 금지' THEN '주문서 준비 예약 · 중복 확인 후 결제 전까지만 재시도'
 WHEN w.work_status='READY' AND x.held THEN coalesce(nullif(left(x.note,120),''),CASE
 WHEN x.job_id IS NOT NULL THEN '이전 발주 작업 이력 · 결제 결과 확인 필요'
 WHEN d.member_id IS NULL THEN '배정 해제 · 담당자 지정 필요'
 ELSE '배정 보류 · 실행기에서 재개 조건 확인 대기' END)
 WHEN w.work_status='READY' AND d.assigned_at<now()-interval '2 minutes' AND x.owner_id IS NOT NULL
 THEN '발주 대기 지연 · 실행센터 연결 또는 선행 주문 확인 필요'
 END AS reason, coalesce(g.cancel_requested_at,j.changed_at,d.assigned_at,w.requested_at) AS stamp
 FROM gm_auto_order_work w JOIN gm_auto_order a USING(auto_order_no)
 JOIN gm_order g ON g.order_no=a.order_no
 LEFT JOIN gm_dispatch_assignment d ON d.work_id=w.work_id
 LEFT JOIN gm_dispatch_job j ON j.work_id=w.work_id AND j.state<>'RELEASED'
 LEFT JOIN gm_dispatch_auto x ON x.work_id=w.work_id
 WHERE w.work_type='ORDER'
 AND (j.state IN ('CHECKING','VERIFY') OR w.work_status IN ('READY','FAILED')
 OR upper(g.customer_status) IN ('CANCEL_REQUESTED','CANCEL_PARTIAL_REQUESTED','CANCEL_PROCESSING'))
 AND ($1::text IS NULL OR (j.member_id=$1 AND j.shop=$2)
 OR (j.id IS NULL AND d.member_id=$1 AND d.shop=$2 AND w.admin_id=$1))
 UNION ALL
 SELECT i.order_no,'자동 배정 실패 · 주문 동기화 확인 필요',i.arrived FROM gm_dispatch_inbox i
 WHERE $1::text IS NULL AND NOT i.synced AND i.attempts>=5
 )
 SELECT order_no,reason,count(*) OVER() AS total FROM issues WHERE reason IS NOT NULL
 ORDER BY (reason LIKE '%취소%') DESC,stamp DESC NULLS LAST LIMIT 30`,[member?.id??null,member?.shop??null]);
 return {total:Number(rows[0]?.total||0),issues:rows.map(({order_no,reason})=>({order_no,reason}))};
};
