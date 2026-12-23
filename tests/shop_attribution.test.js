'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs');
const {processOne}=require('../services/shop_attribution');
test('new orders capture purchase-time agency, retry failed lookups and keep assigned seller',async()=>{
 const {PGlite}=require(process.env.GM_PGLITE||'@electric-sql/pglite');
 const db=new PGlite();
 try{
 await db.exec("create table gm_order(order_no text primary key,member_id text,order_status text);insert into gm_order values('old','a','ordered')");
 await db.exec(fs.readFileSync('migrations/161_order_shop_attribution.sql','utf8').replace(/^\uFEFF/,''));
 await db.exec(`insert into gm_order values('guest',null,'ordered'),('n','A','PENDING_DETAIL');
 update gm_order set order_status='completed' where order_no='old';`);
 assert.equal(await processOne(db),false);
 await db.exec("update gm_order set order_status='ordered' where order_no='n'");
 let originalTime;
 await assert.rejects(processOne(db,async(member,at)=>{originalTime=at;throw Error('offline')}));
 await db.exec("update gm_order_shop_attribution set next_try=now()");
 const lookup=async(member,at)=>{
  assert.equal(at,originalTime);assert.equal(member,'A');assert.match(at,/\.\d{6}Z$/);
  return {shop:'AG000002',operator:'owner',purchase:'4'};
 };
 assert.equal(await processOne(db,lookup),true);
 await db.exec("update gm_order set order_status='completed' where order_no='n'");
 assert.equal(await processOne(db),false);
 assert.deepEqual((await db.query('select order_no,shop,seller_id,purchase_id,state from gm_order_shop_attribution')).rows,[{order_no:'n',shop:'AG000002',seller_id:'owner',purchase_id:'4',state:'assigned'}]);
 await db.exec("insert into gm_order values('new','A','ordered')");
 await processOne(db,async()=>({shop:'AG000003',operator:'next',purchase:'5'}));
 await db.exec("update gm_order set order_status='completed' where member_id='A'");
 assert.deepEqual((await db.query("select order_no,seller_id from gm_order_shop_attribution where buyer='A' order by order_no")).rows,
  [{order_no:'n',seller_id:'owner'},{order_no:'new',seller_id:'next'}]);
 await db.exec("insert into gm_order values('none','B','ordered')");
 await processOne(db,async()=>null);
 assert.equal((await db.query("select state from gm_order_shop_attribution where order_no='none'")).rows[0].state,'unassigned');
 }finally{await db.close()}
});
