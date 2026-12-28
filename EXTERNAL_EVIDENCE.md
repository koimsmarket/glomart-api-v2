# 외부상품 증빙 모듈 (발급 비활성)

외부상품 전용 gm_orderform.html에서만 신청을 받는다. 카페24 자체 결제와 혼합 주문, 샵의 매입 증빙은 별도다. 실제 발행과 국세청 전송 작업은 없다.

## 반영 순서

1. 운영 전 별도 DB에서 migrations/208_external_evidence.sql 실행. gm_order의 환불·세액·구매확정 열이 필요하다. 암호화 키 GM_AUTO_ORDER_CREDENTIAL_KEY를 기존 키와 호환되게 관리한다.
2. routes/order.js와 services/external_evidence.js를 함께 적용한다. G-PAY는 prepare 시 암호화해 저장하고 주문 생성 시 확정한다. 증빙 정보는 결제 복구 스냅샷에 포함하지 않는다.
3. 모바일의 module/server/GM_EXTERNAL_EVIDENCE.js, module/server/GM_ORDERFORM_ORDER.js, mobile/order/gm_orderform.html 순서로 반영한다. 서버보다 먼저 주문서를 변경하지 않는다.

## 상태 확인

- gm_external_evidence_queue에는 개인정보가 없다. CASH_REQUEST는 접수, INVOICE_BATCH는 구매확정 후 일괄 처리 후보이다. CHECK_OBLIGATION은 미신청 건의 의무발급 검토 대상이다.
- 발급 전 실제 현금성 결제금액, 발급 사업자, 과세·면세 구분, 세금계산서 발급기한, 기존 발급 여부를 검증해야 한다. CHECK_TAX_SPLIT은 배송비, 적립금, 부분환불 등을 반영한 금액을 검토할 때까지 보류한다.
- 취소 신청은 ON_HOLD, 거절·철회는 원상 복귀한다. 미입금 취소는 VOID이고 환불액은 0이다. 지급 완료 후 취소는 customer_status가 CANCEL_COMPLETED 또는 CANCEL_PARTIAL_COMPLETED이고 refund_status가 COMPLETED, refund_completed_at이 기록된 경우만 반영한다. refund_amount는 원 주문의 누적 실환불액이며 actual_payment_amount는 최초 실결제액이다. 원장 갱신은 같은 트랜잭션에서 한 번에 처리한다. 신청 단계의 예상액은 사용하지 않는다.
- 기존 부분취소 API는 신청까지만 지원한다. 확정 처리자가 위 상태와 누적 환불액을 기록해야 한다. 회차별 금액을 누적액으로 입력하면 안 된다. 승인번호별 실제 발급 취소 전에는 발급 이력과 부분환불 세액 배분이 필요하다.
- gm_external_evidence_adjustment에서 중복 제거된 차액을 확인한다. 이미 부분취소한 뒤 남은 잔액을 취소할 때에도 팝빌에서는 원거래의 부분취소로 처리한다.

## 검증

테스트 의존성은 별도 폴더에 @electric-sql/pglite, jsdom@26, popbill@1.64.2를 설치하여 NODE_PATH에 연결한다. GM_MOBILE_ROOT를 Mobile 경로로 설정한다.

    node --test tests/external_evidence.test.js tests/order_entry.test.js tests/refund166.test.js tests/regular_cancel.test.js

승인된 테스트 계정이 있을 때만 POPBILL_LINK_ID, POPBILL_SECRET_KEY, POPBILL_TEST_CORP_NUM과 GM_RUN_POPBILL_SANDBOX=1을 설정하고 node tests/evidence_popbill_sandbox.cjs를 실행한다. 샘플 거래 2건에 전체취소 1회, 부분취소 2회를 시도한다. 테스트 서버 호스트만 허용한다. 중간에 실패하면 테스트 계정의 기존 결과부터 확인한다.
