const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs');
const {PGlite}=require('@electric-sql/pglite');
test('count verified G-PAY debits once and restore only missing payment times',async t=>{
 const db=new PGlite();t.after(()=>db.close());
 const src=fs.readFileSync('auto-order/routes/auto_order_dashboard.js','utf8');
 const summary=new Function(src.slice(src.indexOf('function qIdent'),src.indexOf('async function buildSummary'))+
   src.split('async function buildSummary')[1].replace(/^/,'async function buildSummary').split('\n}')[0]+'\n}\nreturn buildSummary')();
 await db.exec(`CREATE TABLE gm_order(order_no text,payment_method text,payment_completed_at timestamp,actual_payment_amount integer, ordered_at timestamp default now(),updated_at timestamp default now(),point_reward_pending_amount integer,point_reward_status text);
 CREATE TABLE gm_purchase_saga(tx_id text,order_no text,gpay_amount bigint,gpay_payment_ref text);
 CREATE TABLE gm_purchase_saga_event(tx_id text,created_at timestamptz,event_key text,step text,result text);
 INSERT INTO gm_order VALUES ('1','GPAY',null,8400),('2','GPAY',now(),8400),('3','GPAY',null,8400),('4','BANK',null,8400);
 INSERT INTO gm_purchase_saga VALUES ('x','1',8400,'ref'),('y','3',8400,'ref2');
 INSERT INTO gm_purchase_saga_event VALUES ('x',now(),'GPAY_PAID','GPAY_DEBIT','COMMITTED'),('x',now(),'GPAY_PAID','GPAY_DEBIT','COMMITTED'),('y',now(),'GPAY_PAID','GPAY_DEBIT','FAILED');`);
 async function check(){const r=await summary(db);assert.equal(r.today_paid_count,2);assert.equal(r.today_paid_amount,16800);assert.equal(r.month_paid_amount,16800)}
 await check();
 const update=fs.readFileSync('routes/order.js','utf8').match(/UPDATE gm_order SET point_reward_pending_amount=\$2,[^`]+/)[0];
 await db.query(update,['1',10,'x']);
 assert.ok((await db.query("SELECT payment_completed_at FROM gm_order WHERE order_no='1'")).rows[0].payment_completed_at);
 await check();
});
