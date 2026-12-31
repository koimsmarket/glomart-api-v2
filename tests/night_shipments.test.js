const test=require('node:test'),assert=require('node:assert/strict');
const {windowAt,reconcile,linked}=require('../auto-order/services/night_shipments');
test('KST nightly window includes start and excludes end even across midnight',()=>{
 for(const [t,v] of [['22:59',false],['23:00',true],['00:01',true],['03:00',false]])assert.equal(windowAt(t,'23:00','03:00'),v);
 assert(!windowAt('01:59','02:00','06:00'));
});
test('skip delivered or confirmed items and refuse unrelated shops in trial',async()=>{
 const ctx={actor:{browser:'device'},g:{shop:'other',member_id:'other',kind:'BUSINESS'},check(v){assert.ok(v)},b:{op:'next',test:true},db:{async query(q){
 if(q.includes('gm_runtime_config'))return {rows:[{tm:'02:30'}]};
 if(q.includes('gm_order_item')){assert.match(q,/shipping_completed_at IS NOT NULL/);assert.match(q,/purchase_confirmed_at IS NULL/);
 assert.ok(q.includes("upper(coalesce(i.item_order_status,'')) ~ 'CANCEL|REFUND|RETURN|EXCHANGE'"));
 assert.ok(q.includes("a.cancel_status='NONE' AND a.return_status='NONE' AND a.exchange_status='NONE'"));}
 return {rows:[]};
 }}};
 await assert.rejects(reconcile(ctx));ctx.b.test=false;
 assert.equal((await reconcile(ctx)).count,0);
});
test('night SQL only selects active undelivered orders without claims',async t=>{
 const {PGlite}=require('@electric-sql/pglite');
 const db=new PGlite();t.after(()=>db.close());
 await db.exec(`
 CREATE TABLE gm_dispatch_job AS SELECT 1 id,'o' order_no,'v' vendor_no,1 profile_id,14900 cost,1 work_id,'me' member_id,'s' shop,'CPKR' mall,'DONE' state;
 CREATE TABLE gm_dispatch_result AS SELECT 1 job_id,now() confirmed_at,'s' payer_shop;
 CREATE TABLE gm_dispatch_log(actor text,action text,details jsonb);
 CREATE TABLE gm_auto_order_work AS SELECT 1 work_id,2 auto_order_no,'COMPLETED' work_status;
 CREATE TABLE gm_auto_order AS SELECT 2 auto_order_no,'o' order_no,'CPKR' mall_code,'v' mall_order_no,'ORDERED' order_status,'COMPLETED' process_status,'NONE' cancel_status,'NONE' return_status,'NONE' exchange_status;
 CREATE TABLE gm_dispatch_profile AS SELECT 1 id,true enabled,'me' member_id,'s' shop,'CPKR' mall;
 CREATE TABLE gm_order AS SELECT 'o' order_no,'SHIPPING' seller_status,'' customer_status,'' cs_status,'' cancel_status,'' refund_status,null::timestamp purchase_confirmed_at,'N' purchase_confirmed_yn,0 refund_amount,null::timestamp refund_completed_at,'shipping' shipping_status;
 CREATE TABLE gm_order_item AS SELECT 'o' order_no,'CPKR' mall_code,'test' product_name,1 quantity,'' tracking_number,'CPKR_1_2_3' pi_ii_vi,null::timestamp shipping_completed_at,'shipping' item_shipping_status,'ORDERED' item_order_status;
 `);
 const count=async()=> (await db.query(linked,['me','s'])).rows.length;
 assert.equal(await count(),1);
 await db.exec(`UPDATE gm_dispatch_result SET confirmed_at=null;
 INSERT INTO gm_dispatch_log VALUES('me','mobileReceipt','{"shop":"s","order":"o","vendor":"v","profile":"1","cost":14901,"ticket":"7"}')`);
 assert.equal(await count(),0);
 await db.exec("UPDATE gm_dispatch_log SET details=jsonb_set(details,'{cost}','14900')");
 assert.equal(await count(),1);
 for(const sql of [
  "UPDATE gm_auto_order SET exchange_status='REQUESTED'",
  "UPDATE gm_auto_order SET return_status='COMPLETED'",
  "UPDATE gm_order_item SET item_order_status='RETURN_PROCESSING'",
  "UPDATE gm_order_item SET item_order_status='EXCHANGE_REQUESTED'",
  "UPDATE gm_order SET purchase_confirmed_yn='Y'",
  "UPDATE gm_order_item SET shipping_completed_at=now()"
 ]){
  await db.exec('BEGIN; '+sql);
  assert.equal(await count(),0,sql);
  await db.exec('ROLLBACK');
 }
});
test('return requires receipt and confirmation before refunds',async()=>{
 const {apply}=require('../services/cancel_refund');
 const ok={return_received_at:'today',return_confirm_yn:'Y'};
 for(const [customer_status,rows] of [
  ['RETURN_REQUESTED',[ok]],['RETURN_PROCESSING',[ok]],['RETURN_COMPLETED',[]],
  ['RETURN_COMPLETED',[{...ok,return_received_at:null}]],
  ['RETURN_COMPLETED',[ok,{...ok,return_confirm_yn:'N'}]]
 ])await assert.rejects(apply({query:async()=>({rows})},{customer_status},{}),/return_confirmation_required/);
});
