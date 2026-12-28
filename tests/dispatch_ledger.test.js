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
test('history reader limits interaction to tabs and sends no product or account details',async()=>{
 const src=fs.readFileSync('auto-order-client/pc-runner/manual/extension/ledger.js','utf8');
 const time='2026.12.28 (월) 14:01 |';
 const entries={머니:['충전[잔액충전] 상품, 12345678901쿠페이 머니100,000원100,000원(잔액)','결제[결제] 상품, 12345678901쿠페이 머니-21,690원78,310원(잔액)'],계좌:['결제쿠페이 계좌이체테스트은행100,000원'],카드:['결제테스트카드1,500원','취소테스트카드1,500원']};
 let active='머니';
 const tabs=Object.keys(entries).map(innerText=>({innerText,getClientRects:()=>[{}],closest:()=>null,click:()=>{active=innerText}}));
 const frame={location:{pathname:'/rocketpay/balance/history/historyList'},querySelectorAll:()=>tabs.concat(entries[active].map(s=>({innerText:time+s})))};
 const document={body:{innerText:'쿠페이 머니 78,310 원 자동 충전'},querySelectorAll:s=>s==='iframe'?[{contentDocument:frame}]:[]};
 const read=require('node:vm').runInNewContext(src+'\nreadTransactions',{location:new URL('https://rocketpay.coupang.com/rocketpay/mypage'),document,chrome:{runtime:{onMessage:{addListener(){}}}},setTimeout:fn=>fn()});
 const r=await read();
 assert.equal(r.balance,78310);assert.equal(r.rows.length,5);
 assert.equal(r.rows[1].method,'CARD');assert.equal(r.rows[1].amount,1500);assert.equal(r.rows[2].kind,'CANCEL');
 assert.equal(r.rows[4].vendor,'12345678901');assert.doesNotMatch(JSON.stringify(r),/테스트|상품/);
});
