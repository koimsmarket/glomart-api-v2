const {test}=require('node:test'),assert=require('node:assert/strict');
const {PGlite}=require('@electric-sql/pglite');
const {list}=require('../services/order_history_service');
test('history tabs filter before pagination, isolate members and split partial claims',async t=>{
 const db=new PGlite();
 t.after(()=>db.close());
 await db.exec(`CREATE TABLE gm_order(member_id text,order_no text,ordered_at timestamp,created_at timestamp,
 seller_status text,order_status text,customer_status text,cs_status text,cancel_status text,cs_reason_text text);
 CREATE TABLE gm_order_item(order_no text,pi_ii_vi text,created_at timestamp,quantity int);
 INSERT INTO gm_order(member_id,order_no,customer_status) VALUES
 ('a','1','NONE'),('a','2','CANCEL_COMPLETED'),('a','3','EXCHANGE_REQUESTED'),('a','4','RETURN_PROCESSING'),
 ('a','5','CANCEL_PARTIAL_REQUESTED'),('a','6','CANCEL_WITHDRAWN'),('b','7','NONE');
 UPDATE gm_order SET cs_reason_text='[GM_CS_SELECTED_ITEMS_V001] ["x:y:1"]' WHERE order_no='5';
 INSERT INTO gm_order_item VALUES ('5','x:y',now(),1),('5','z',now(),1);`);
 const run=(mode,extra={})=>list(db,{member_id:'a',mode,...extra});
 const left=await run('active'),right=await run('cs');
 assert.deepEqual(left.counts,{active:3,cs:5,total:6});
 assert.deepEqual(left.orders.map(o=>o.order_no),['6','5','1']);
 assert.deepEqual(right.orders.map(o=>o.order_no),['6','5','4','3','2']);
 assert.deepEqual(left.orders[1].items.map(i=>i.pi_ii_vi),['z']);
 assert.deepEqual(right.orders[1].items.map(i=>i.pi_ii_vi),['x:y']);
 assert.equal((await run('active',{page:2,limit:2})).orders[0].order_no,'1');
 assert.equal((await run('',{cs_only:'1'})).total,5);
 assert.equal((await run('')).total,6);
 await db.exec(`ALTER TABLE gm_order ADD COLUMN shipping_status text;
 ALTER TABLE gm_order_item ADD COLUMN tracking_number text, ADD COLUMN carrier_name text, ADD COLUMN item_shipping_status text;
 CREATE TABLE gm_dispatch_log(id serial, action text, details jsonb);
 CREATE TABLE gm_member(member_id text,refund_bank_name text,refund_account_no text,refund_account_holder text);
 CREATE TABLE gm_deposit_transaction(transaction_id serial,order_no text,member_id text,transaction_type text,withdraw_amount int);
 CREATE TABLE gm_cancel_refund(order_no text,member_id text,origin text,method text,cash int,points int,deposit int,state text);
 UPDATE gm_order SET seller_status='SHIPPING',shipping_status='shipped' WHERE order_no='1';
 INSERT INTO gm_order_item VALUES ('1','sku',now(),1,'12345678','로켓배송','shipped');
 INSERT INTO gm_dispatch_log(action,details) VALUES
 ('shipment','{"order":"1","invoice":"12345678","arrival":"2026-12-29"}'),
 ('shipment','{"order":"1","invoice":"23456789","arrival":"2026-12-30"}'),
 ('shipment','{"order":"7","invoice":"12345678","arrival":"2026-12-31"}');`);
 const opts={member_id:'a',order_no:'1'};
 for(const row of [(await run('active')).orders.find(x=>x.order_no==='1'),await require('../services/order_history_service').detail(db,opts)]){
  assert.equal(row.display_status,'배송시작');
  assert.equal(row.items[0].expected_arrival,'2026-12-29');
  assert.equal(row.items[0].tracking_number,'12345678');
  assert.equal(row.items[0].carrier_name,'로켓배송');
  assert.equal(row.actions.shipping_trace,true);
 }
});