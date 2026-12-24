'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('fs');
const {PGlite}=require('@electric-sql/pglite');
const f=require('../services/cancel_refund');
test('refund routes, split balances, review, proof and retry',async t=>{
 const db=new PGlite();
 t.after(()=>db.close());
 const c={query:(...args)=>db.query(...args),release(){}},pool={connect:async()=>c};
 await db.exec(fs.readFileSync('migrations/166_order_refund.sql','utf8'));
 await db.exec(fs.readFileSync('migrations/128_gm_point_reward.sql','utf8').split('ALTER TABLE')[0]+';COMMIT;');
 await db.exec("CREATE TABLE gm_member(member_id text,point_balance bigint,deposit_balance bigint,usable_balance bigint,updated_at timestamp,refund_bank_name text,refund_account_no text,refund_account_holder text);INSERT INTO gm_member VALUES('u',0,0,0,now(),'test','1','u');INSERT INTO gm_point_balance(member_id,balance_amount) VALUES('u',0);"+
 "CREATE TABLE gm_deposit_balance(member_id text primary key,balance_amount bigint,updated_at timestamp);CREATE TABLE gm_deposit_transaction(transaction_id serial,member_id text,order_no text,transaction_type text,bank_transaction_id bigint,transaction_at timestamp,deposit_amount bigint,withdraw_amount bigint,balance_after bigint,description text,created_at timestamp);"+
 "CREATE TABLE gm_order(order_no text,member_id text default 'u',refund_status text,refund_amount bigint,refund_method text,refund_completed_at timestamp,updated_at timestamp,point_reward_pending_amount bigint,point_reward_status text,customer_status text default 'CANCEL_COMPLETED');CREATE TABLE gm_purchase_saga(order_no text,member_id text,gpay_amount bigint,point_used_krw bigint,status text,gpay_payment_ref text);"+
 "CREATE TABLE gm_bank_transaction(bank_transaction_id bigint,matched_order_no text,matched_amount bigint,process_status text,source_type text,deposit_amount bigint,withdraw_amount bigint);INSERT INTO gm_order(order_no) VALUES('A'),('B'),('C'),('D');INSERT INTO gm_purchase_saga VALUES('A','u',800,200,'ORDER_PAID','ref');INSERT INTO gm_point_transaction(member_id,order_no,transaction_type,use_amount,balance_after) VALUES('u','A','ORDER_USE',200,0);INSERT INTO gm_deposit_transaction(member_id,order_no,transaction_type,withdraw_amount) VALUES('u','B','ORDER_USE',300)");
 const o={order_no:'A',member_id:'u',actual_payment_amount:800,total_payment_price:1000};
 await db.exec("CREATE TABLE gm_order_item(order_no text,created_at timestamp,pi_ii_vi text);");
 const detail=await require('../services/order_history_service').detail(c,o);
 assert.equal(detail.refund_breakdown,null);
 const p=await f.split(c,o);
 assert.deepEqual(p,{cash:800,points:200,deposit:0,origin:'GPAY'});
 assert.throws(()=>f.destination(p,'BANK'));
 await assert.rejects(f.split(c,{...o,actual_payment_amount:900}));
 await f.apply(c,o,p,'GPAY',false);
 await assert.rejects(f.apply(c,o,p,'GPAY',false));
 const one=async sql=>(await db.query(sql)).rows[0];
 assert.equal(Number((await one('SELECT * FROM gm_member')).point_balance),200);
 const order={...o,order_no:'B',actual_payment_amount:700};
 const b=await f.split(c,order);
 assert.equal(b.deposit,300);
 assert.throws(()=>f.destination(b,'DEPOSIT'));
 assert.throws(()=>f.destination(b,''));
 await f.apply(c,order,b,'GPAY',false);
 assert.equal(Number((await one('SELECT * FROM gm_member')).deposit_balance),300);
 await f.apply(c,{...order,order_no:'C'},{...b,deposit:0},'BANK',false);
 await f.apply(c,{...order,order_no:'D'},p,'GPAY',true);
 assert.equal(Number((await one('SELECT * FROM gm_member')).point_balance),200);
 assert.equal((await one("SELECT * FROM gm_order WHERE order_no='C'")).refund_status,'PENDING');
 let sent=[];
 const send=async row=>{sent.push(row.order_no);return {ok:true,request_id:'r',member_id:'u',order_no:row.order_no,refund_amount_g:row.cash}};
 await f.deliver(pool,send);await f.deliver(pool,send);
 assert.deepEqual(sent,['A']);
 await db.exec("INSERT INTO gm_bank_transaction VALUES(1,'B',700,'MATCHED','FILE',700,0);UPDATE gm_cancel_refund SET retry_at=now()");
 await f.deliver(pool,async()=>{throw Error('timeout')});
 await db.exec("UPDATE gm_cancel_refund SET retry_at=now()");
 await f.deliver(pool,send);await f.deliver(pool,send);
 assert.deepEqual(sent,['A','B']);
 assert.equal((await one("SELECT * FROM gm_order WHERE order_no='B'")).refund_status,'COMPLETED');
});
