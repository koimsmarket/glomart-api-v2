'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {labels,render}=require('../auto-order/services/dispatch_push_text');
const {probe,drain}=require('../auto-order/services/dispatch_push');
test('all UI languages include both events and a separate test label',()=>{
 assert.equal(Object.keys(labels).length,25);
 for(const lang of Object.keys(labels))for(const kind of ['paid','cancel']){
  const p=render(lang,kind,'AG000001',true);
  assert.ok(p.title.length<=100&&p.body.length<=500&&p.title.includes(labels[lang][3]));
  assert.equal(p.source_lang,lang);
 }
 assert.equal(render('zh-TW','paid','s').source_lang,'tw');
 assert.equal(render('vi_VN','cancel','s').source_lang,'vi');
});
test('committed orders and cancellation requests fan out once, excluding revoked, unrelated and opted-out shops',async t=>{
 const {PGlite}=require(process.env.SHOP_TEST_PGLITE||'@electric-sql/pglite');
 const db=new PGlite();t.after(()=>db.close());
 await db.exec(`CREATE TABLE gm_order(order_no text,customer_status text,payment_status text);
 CREATE TABLE gm_order_item(order_no text);CREATE TABLE gm_auto_order(order_no text);
 CREATE TABLE gm_order_shop_attribution(order_no text,shop text);
 CREATE TABLE gm_dispatch_grant(member_id text,kind text,shop text,enabled boolean);
 CREATE TABLE gm_member(member_id text,language_code text,allow_message_personal text);
 CREATE TABLE gm_shop_seller_terms(shop text,seller_id text,seller_kind text,effective_at timestamptz);
 CREATE TABLE gm_message_personal(message_no text PRIMARY KEY,member_id text,message_type text,title text,message text,move_type text,move_value text,action_json jsonb,priority text);
 INSERT INTO gm_dispatch_grant VALUES('derzon','HQ','AG000001',true),('branch','BUSINESS','AG000002',true),('other','BUSINESS','AG000003',true),('old','BUSINESS','AG000002',true),('gone','HQ','AG000001',false),('out','HQ','AG000001',true);
 INSERT INTO gm_member VALUES('derzon','vi','Y'),('branch','en','Y'),('out','ko','N');
 INSERT INTO gm_shop_seller_terms VALUES('AG000002','branch','business',now());
 INSERT INTO gm_order_shop_attribution VALUES('a','AG000002');INSERT INTO gm_order_item VALUES('a'),('b');`);
 const sql=require('fs').readFileSync('migrations/211_dispatch_push.sql','utf8');
 await db.exec(sql);await db.exec(sql);
 const seen=[],send=async p=>{seen.push(p);return 1};
 assert.equal((await probe(db,'other',send)).ok,false);
 assert.deepEqual((await probe(db,'derzon',send)).roles,['HQ','SHOP']);
 assert.equal(seen.length,2);assert.equal((await db.query('SELECT * FROM gm_message_personal')).rows.length,0);
 seen.length=0;
 await db.exec("BEGIN;INSERT INTO gm_order VALUES('b','NONE','PAID');ROLLBACK;INSERT INTO gm_order VALUES('a','NONE','WAIT');UPDATE gm_order SET payment_status='PAID';UPDATE gm_order SET payment_status='PAID';");
 await drain(db,send);await drain(db,send);
 assert.deepEqual(seen.map(p=>p.source_lang).sort(),['en','vi']);
 await db.exec("UPDATE gm_order SET customer_status='CANCEL_PARTIAL_REQUESTED';UPDATE gm_order SET customer_status='CANCEL_PARTIAL_PROCESSING';");
 await drain(db,send);assert.equal(seen.length,4);
 await db.exec("UPDATE gm_order SET customer_status='CANCEL_COMPLETED';INSERT INTO gm_order VALUES('b','NONE','PAID');");
 await drain(db,send);assert.equal(seen.length,5);
 assert.equal(new Set(seen.map(p=>p.message_no)).size,5);
 assert.equal((await db.query('SELECT * FROM gm_message_personal')).rows.length,5);
});
