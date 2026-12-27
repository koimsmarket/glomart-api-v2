'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {PGlite}=require('@electric-sql/pglite');
const sync=require('../auto-order/services/dispatch_preparing');
const {normalizeOrder}=require('../services/order_history_service');
test('dispatch completion and safe reconciliation without any cancel or refund',async t=>{
 const db=new PGlite();t.after(()=>db.close());
 await db.exec(`CREATE TABLE gm_order(order_no text primary key,payment_status text default 'PAID',order_status text default 'ordered',
 seller_status text default 'READY_TO_ORDER',shipping_status text default 'pending',updated_at timestamp,customer_status text,cs_status text,cancel_status text,refund_status text,refund_amount int,refund_completed_at timestamp,purchase_confirmed_at timestamp,purchase_confirmed_yn text);
 CREATE TABLE gm_auto_order(auto_order_no text,order_no text,process_status text default 'COMPLETED',order_status text default 'ORDERED',mall_order_no text default 'vendor',cancel_status text default 'NONE');
 CREATE TABLE gm_order_item(order_no text,tracking_number text,item_shipping_status text);
 INSERT INTO gm_order(order_no) VALUES('new'),('old'),('claim'),('unpaid'),('sent'),('tracking'),('refund'),('no-no'),('cancelled'),('pending');
 INSERT INTO gm_auto_order(auto_order_no,order_no) SELECT order_no,order_no FROM gm_order;
 UPDATE gm_order SET customer_status='CANCEL_REQUESTED' WHERE order_no='claim';
 UPDATE gm_order SET payment_status='WAIT' WHERE order_no='unpaid';
 UPDATE gm_order SET shipping_status='shipping' WHERE order_no='sent';
 INSERT INTO gm_order_item VALUES('tracking','123','pending');
 UPDATE gm_order SET refund_status='DONE' WHERE order_no='refund';
 UPDATE gm_order SET order_status='CANCELLED' WHERE order_no='cancelled';
 UPDATE gm_auto_order SET mall_order_no='' WHERE order_no='no-no';
 UPDATE gm_auto_order SET process_status='READY' WHERE order_no='pending';`);
 assert.equal(await sync(db,'new'),1);
 assert.equal(await sync(db),1);
 assert.equal(await sync(db),0);
 const rows=(await db.query("SELECT * FROM gm_order WHERE seller_status='PREPARING' ORDER BY order_no")).rows;
 assert.deepEqual(rows.map(r=>r.order_no),['new','old']);
 for(const r of rows){
  const o=normalizeOrder(r,[{mall_code:'CPKR',quantity:1}]);
  assert.equal(o.display_status,'배송준비중');
  assert.equal(o.actions.direct_cancel,false);assert.equal(o.actions.cancel_request,true);
 }
});
