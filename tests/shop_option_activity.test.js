'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('fs');
const {report,summarize}=require('../services/shop_option_activity');
const {one}=require('../services/shop_cart_activity');
const shop='AG000001',member='seller',month='2026-12';
const a='12001_22222_33333',b='12001_22223_33334';
test('Withdrawn or malformed cases are not whole-line refunds',()=>{
 const r={order_no:'A',mall:'CPKR',pi:a,quantity:5,lines:1};
 for(const status of ['RETURN_WITHDRAWN','EXCHANGE_REQUESTED','RETURN_REJECTED','RETURN_COMPLETED']){
  const [p]=summarize([{...r,customer_status:status,selection:'invalid'}]);
  assert.equal(p.returned+p.exchange,0);
 }
 assert.equal(summarize([{...r,customer_status:'RETURN_COMPLETED'}])[0].returnedQty,5);
});
test('KST activity, seller boundaries, cart retry and completed option quantities',{skip:!process.env.GM_PGLITE},async()=>{
 const db=new (require(process.env.GM_PGLITE).PGlite)();
 try{
 await db.exec(`create table gm_order(order_no text primary key,member_id text,order_status text,seller_status text,customer_status text,cs_status text,cs_reason_text text,cs_requested_at timestamp,payment_status text);
 create table gm_order_shop_attribution(order_no text,buyer text,shop text,seller_id text,state text,captured_at timestamptz);
 create table gm_order_item(order_no text,mall_code text,source_mall text,pi_ii_vi text,product_name text,option_name text,option_value text,quantity int,item_order_status text);
 create table gm_product(product_uid text primary key,product_name text,product_id text,mall_code text);
 create table gm_main_display(product_uid text,shop text,market text,section text,enabled boolean,starts_at timestamp,ends_at timestamp);
 insert into gm_order(order_no,member_id,payment_status) values('A','user','paid'),('B','user','paid'),('C','user','pending');
 insert into gm_order_shop_attribution select order_no,member_id,'AG000001','seller','assigned','2026-11-30 15:00:00Z' from gm_order;
 insert into gm_order_item select order_no,'CPKR',null,'${a}','상품','중량','3kg',3,'paid' from gm_order;
 insert into gm_order_item values ('A','CPKR',null,'${b}','상품','중량','4kg',2,'paid');`);
 const sql=fs.readFileSync('migrations/222_shop_option_activity.sql','utf8');
 await db.exec(sql);await db.exec(sql);
 const read=async()=> (await report(db,member,shop,month)).products[0];
 const cs=(kind,selection,date)=>db.query("update gm_order set customer_status=$1,cs_reason_text=$2,cs_requested_at=$3 where order_no='A'",[kind,'reason\n[GM_CS_SELECTED_ITEMS_V001] '+JSON.stringify(selection),date]);
 await cs('RETURN_REQUESTED',[a+':1',b+':2'],'2027-01-01');
 assert.equal((await read()).returned,0);
 for(let i=0;i<2;i++)await cs('RETURN_COMPLETED',[a+':1',b+':2'],'2027-01-01');
 await cs('EXCHANGE_COMPLETED',[a+':1'],'2027-01-02');
 await db.exec("update gm_order set customer_status='CANCEL_COMPLETED' where order_no='B'");
 await db.query("insert into gm_shop_cart_wait(buyer,captured_at,options) values('user','2026-12-01 00:00:00Z',$1)",[JSON.stringify([{mall:'CPKR',pi:a}])]);
 const lookup=async()=>({shop,operator:member});
 assert.equal(await one(db,lookup),true);assert.equal(await one(db,lookup),false);
 const p=await read();
 assert.deepEqual([p.orders,p.qty,p.cart,p.cancel,p.cancelQty,p.returned,p.returnedQty,p.exchange,p.exchangeQty],[2,8,1,1,3,1,3,1,1]);
 assert.equal(p.options.length,2);assert.equal(p.options[1].returnedQty,2);
 assert.deepEqual(await read(),p);assert.ok(!JSON.stringify(p).includes('user'));
 for(const args of [['other',shop,month],[member,'AG000002',month],[member,shop,'2026-11']])assert.equal((await report(db,...args)).total,0);
 await db.exec("insert into gm_shop_cart_month select 'AG000001','seller','2026-12-01','CPKR',i::text||'_22222_33333',1 from generate_series(13000,13030)i");
 const scoped=await report(db,member,shop,month,1,['13030','12001']);
 assert.deepEqual(scoped.products.map(p=>p.pid),['12001','13030']);
 assert.equal(scoped.products[0].orders,2);
 for(const bad of [null,[],['x'],Array(31).fill('12001')])assert.equal(await report(db,member,shop,month,1,bad),null);
 const first=await report(db,member,shop,month),next=await report(db,member,shop,month,2);
 assert.equal(first.total,32);assert.equal(first.products.length,30);assert.equal(next.products.length,2);
 assert.equal(new Set([...first.products,...next.products].map(x=>x.pid)).size,32);
 assert.equal(first.products[0].orders,2);
 await cs('CANCEL_PARTIAL_COMPLETED',[a+':1'],'2027-01-03');
 assert.equal((await read()).cancelQty,4);
 }finally{await db.close()}
});
