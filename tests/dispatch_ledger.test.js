'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs');
const {PGlite}=require('@electric-sql/pglite'),{sync,read}=require('../auto-order/services/dispatch_ledger');
test('profile-scoped cash, transfers, cards, reimport and order search',async t=>{
 const db=new PGlite();t.after(()=>db.close());
 await db.exec(`CREATE TABLE gm_dispatch_profile(id bigint primary key,login text);
 INSERT INTO gm_dispatch_profile VALUES(1,'first'),(2,'other');
 CREATE TABLE gm_dispatch_job(id bigint,work_id bigint,order_no text,profile_id bigint,shop text,member_id text,mall text,state text,vendor_no text);
 INSERT INTO gm_dispatch_job VALUES(3,4,'LOCAL',1,'shop','me','CPKR','DONE','12345678901');
 CREATE TABLE gm_auto_order_work(work_id bigint,auto_order_no text);INSERT INTO gm_auto_order_work VALUES(4,'AUTO');
 CREATE TABLE gm_dispatch_card_tax(job_id bigint,total bigint,recorded_at timestamptz);`);
 for(let i=0;i<2;i++)await db.exec(fs.readFileSync('migrations/219_dispatch_ledger.sql','utf8'));
 const g={shop:'shop',member_id:'me'},p={id:1,login:'first'};
 const item={time:'2026-12-28 14:01',method:'MONEY',vendor:'12345678901'};
 const b={balance:78310,rows:[{...item,kind:'PAY',amount:21690,balance:78310},{...item,kind:'TOPUP',amount:100000,balance:100000},
 {...item,method:'TRANSFER',kind:'PAY',amount:100000},{...item,method:'CARD',kind:'PAY',amount:900},{...item,method:'CARD',kind:'REFUND',amount:900}]};
 for(let i=0;i<2;i++)await sync(db,g,p,b);
 const r=await read(db,g,{q:'AUTO'});
 assert.equal(r.rows.length,5);assert.equal(Number(r.rows[0].net),21690);assert.equal(Number(r.money.movement),78310);
 assert.equal(Number(r.money.gaps),0);assert.equal((await read(db,{...g,member_id:'x'},{wallet:r.wallet})).rows.length,0);
 await sync(db,g,{id:2,login:'other'},{balance:0,rows:[]});
 assert.equal((await read(db,null,{method:'CARD',q:item.vendor})).rows.length,2);
 assert.equal((await read(db,null,{})).accounts.length,2);
 await assert.rejects(db.transaction(c=>sync(c,g,p,{...b,rows:[{...item,kind:'PAY',amount:-1}]})));
});