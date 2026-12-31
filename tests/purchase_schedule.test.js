const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs');
const {run,read,dueMonth,validate}=require('../services/purchase_schedule');
const {action}=require('../services/order_history_service');
const {confirmOne}=require('../services/purchase_confirm_service');
test('KST and short month',()=>{
 assert.equal(dueMonth('2027-01',31,Date.parse('2027-02-27T14:59Z')),false);
 assert.equal(dueMonth('2027-01',31,Date.parse('2027-02-27T15:00Z')),true);
 assert.throws(()=>validate({auto:true,monthly:true,days:0,day:1}));
});
test('isolated two deliveries: same direct and scheduled accounting, no live calls',async t=>{
 const {PGlite}=require(process.env.GM_PGLITE||'@electric-sql/pglite');
 const db=new PGlite(),pool={query:db.query.bind(db),connect:async()=>({query:db.query.bind(db),release(){}})};
 const key=process.env.GPAY_TRUSTED_CALLER_KEY;
 process.env.GPAY_TRUSTED_CALLER_KEY='offline-test'.repeat(4);
 let calls=0,fail=false;
 t.mock.method(global,'fetch',async(url,opts)=>{
  const b=JSON.parse(opts.body);
  if(url.endsWith('/nonces'))return {ok:true,json:async()=>({ok:true,nonce:'mock'})};
  calls++;
  return {ok:!fail,json:async()=>({ok:true,payment_amount_g:b.order_no.startsWith('chicken')?17880:26030,order_no:b.order_no,settlement_status:'CONFIRMED'})};
 });
 try{
  const one=async q=>(await db.query(q)).rows[0];
  async function sql(prefix){
    await db.exec(fs.readFileSync('migrations/'+fs.readdirSync('migrations').find(x=>x.startsWith(prefix+'_')),'utf8').replace(/^\uFEFF/,''));
  }
  for(const k of ['07','112','149','160'])await sql(k);
  await db.exec(`create table gm_order(order_no text primary key,member_id text,order_status text,payment_status text,shipping_status text,seller_status text,customer_status text,cs_status text,cancel_status text,purchase_confirmed_yn text,total_product_price int,purchase_confirmed_at timestamp,delivered_at timestamp,cafe24_order_no text,payment_method text,point_reward_pending_amount int,point_reward_status text,updated_at timestamp);
  create table gm_order_item(order_no text,pi_ii_vi text,item_order_status text,item_shipping_status text,product_amount int,shipping_completed_at timestamp,primary key(order_no,pi_ii_vi));
  insert into gm_member(member_id) values('A'),('customer');`);
  for(const k of ['128','134','161','162','163','101','164','167','168','169'])await sql(k);
  await db.exec("insert into gm_shop_seller_terms values ('AG000001','A','business','2024-01-01')");
  for(const [item,price,stamp] of [['chicken',17880,'2026-12-30 17:02'],['jelly',26030,'2026-12-29 12:57']]){
    for(const method of ['direct','auto']){
     const no=item+method;
     await db.query(`INSERT INTO gm_order(order_no,member_id,order_status,payment_status,shipping_status,seller_status,customer_status,purchase_confirmed_yn,total_product_price,payment_method,point_reward_pending_amount,point_reward_status)
     VALUES($1,'customer','ordered','PAID','delivered','DELIVERED','NONE','N',$2,'GPAY',$3,'PENDING')`,[no,price,Math.floor(price/1000)*10]);
     await db.query("INSERT INTO gm_order_item VALUES($1,'p','ordered','delivered',$2,$3)",[no,price,stamp]);
     await db.query("INSERT INTO gm_purchase_saga(tx_id,order_no,member_id,product_amount_krw,shipping_amount_krw,gpay_amount,status) VALUES($1,$1,'customer',$2,0,$2,'ORDER_PAID')",[no,price]);
    }
  }
  await db.exec("update gm_order_shop_attribution set state='assigned',shop='AG000001',seller_id='A',purchase_id='1'");
  assert.equal((await read(pool)).auto,false);
  await run(pool);assert.equal(calls,0);
  assert.deepEqual((await db.query("select distinct to_char(shipping_completed_at+interval '7 days','YYYY-MM-DD HH24:MI') due from gm_order_item order by due")).rows.map(x=>x.due),['2027-01-05 12:57','2027-01-06 17:02']);
  const direct=no=>action(pool,{member_id:'customer',order_no:no,action:'purchase_confirm'});
  await assert.rejects(confirmOne(pool,'chickendirect',{member:'other'}),/order_not_found/);
  fail=true;await assert.rejects(direct('chickendirect'),/gpay_confirm_rejected/);
  assert.equal((await one('select count(*)::int n from gm_point_transaction')).n,0);
  assert.equal((await one('select count(*)::int n from gm_shop_commission_line')).n,0);
  fail=false;
  for(const no of ['chickendirect','jellydirect']){await direct(no);await direct(no);}
  await db.exec(`insert into gm_runtime_config(config_key,config_value,value_type,category,mode,enabled) values ('purchase_schedule','{"days":7,"day":1,"auto":true,"monthly":false}','JSON','GPAY','FIXED',true);
  update gm_order_item set shipping_completed_at=(now() at time zone 'Asia/Seoul')-interval '6 days';
  update gm_order set cs_status='RETURN_REQUESTED' where order_no='jellyauto'`);
  await run(pool);assert.equal(calls,3);
  await db.exec("update gm_order_item set shipping_completed_at=(now() at time zone 'Asia/Seoul')-interval '8 days'");
  await run(pool);assert.equal(calls,4);
  await db.exec("update gm_order set cs_status='none' where order_no='jellyauto'");
  await run(pool);await run(pool);assert.equal(calls,5);
  const rows=(await db.query("select o.order_no,o.point_granted_amount,c.amount from gm_order o join gm_shop_commission_line c using(order_no) where c.kind='margin' and o.purchase_confirmed_yn='Y' order by o.order_no")).rows;
  assert.equal(rows.length,4);
  for(const i of [0,2]){
    assert.equal(+rows[i].point_granted_amount,i?260:170);
    assert.equal(rows[i].amount,rows[i+1].amount);assert.ok(+rows[i].amount>0);
  }
  assert.equal((await one('select count(*)::int n from gm_point_transaction')).n,4);
  const closed=async()=> (await one('select count(*)::int n from gm_shop_monthly_settlement')).n;
  assert.equal(await closed(),0);
  const schedule=require('../services/purchase_schedule');
  await db.exec("update gm_runtime_config set config_value='{\"days\":7,\"day\":1,\"auto\":false,\"monthly\":true}' where config_key='purchase_schedule'");
  await run(pool);
  assert.equal(await closed(),0);
  await db.exec("update gm_order set purchase_confirmed_at='2025-04-15'; create temp table lines as select * from gm_shop_commission_line; delete from gm_shop_commission_line; insert into gm_shop_commission_line select order_no,line_id,kind,recipient,amount,'2025-04-01' from lines");
  const gross=+(await one("select sum(amount) gross from gm_shop_commission_line where recipient='A'")).gross;
  const review={month:'2025-04',recipient:'A',kind:'business',profile:'business',review_id:'mock',gross,tax_basis:'not_subject',income_tax:0,local_tax:0};
  await schedule.review(pool,{...review,gross:gross+1});
  await run(pool);
  assert.equal(await closed(),0);
  await schedule.review(pool,review);
  await run(pool);await run(pool);
  assert.equal(await closed(),1);
  assert.equal(+(await one('select total from gm_shop_monthly_settlement')).total,gross);
 } finally{if(key===undefined)delete process.env.GPAY_TRUSTED_CALLER_KEY;else process.env.GPAY_TRUSTED_CALLER_KEY=key;await db.close();}
});