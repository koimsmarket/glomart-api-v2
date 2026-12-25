'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs');
const {PGlite}=require('@electric-sql/pglite');
const {run}=require('../auto-order/services/manual_dispatch');
const {tick,route}=require('../auto-order/services/dispatch_auto');
test('payment queue, parent shop, fallback, manual holds, proof, operator credit and margin',async t=>{
 const db=new PGlite();t.after(()=>db.close());
 const h={hq:true,id:'HQ'},a={id:'derzon',browser:'one'},b={id:'owner',browser:'two'};
 const call=(actor,key,args)=>db.transaction(c=>run(c,actor,key,args));
 const pool={query:(...args)=>db.query(...args),connect:async()=>({release(){},query:(...args)=>db.query(...args)})};
 await db.exec(`CREATE TABLE gm_member(member_id text primary key);
 INSERT INTO gm_member VALUES('derzon'),('owner');
 CREATE TABLE gm_shop_seller_terms(shop text,seller_id text,seller_kind text,effective_at timestamptz default now());
 INSERT INTO gm_shop_seller_terms VALUES('AG000002','owner','business',now());
 CREATE TABLE gm_order_item(order_no text,pi_ii_vi text,mall_code text,product_url text,created_at timestamp,product_name text default 'test',quantity int default 1,product_amount int default 10000);
 CREATE TABLE gm_order(order_no text primary key,member_id text,payment_status text,order_status text,customer_status text,seller_status text,
 receiver_name text,receiver_mobile text,receiver_phone text,receiver_safe_phone text,receiver_zipcode text,receiver_address1 text,receiver_address2 text,delivery_memo text,ordered_at timestamp default now(),total_payment_price int default 10000);`);
 for(const f of ['101_gm_auto_order','161_order_shop_attribution','164_manual_dispatch','167_dispatch_assignment','168_dispatch_auto','115_gm_order_tax_amount'])
  await db.exec(fs.readFileSync('migrations/'+f+'.sql','utf8').replace(/^\uFEFF/,''));
 await call(h,'grant',{member:b.id,kind:'BUSINESS',shop:'AG000002',enabled:true});
 for(const u of [a,b])await call(u,'bind',{confirmed:true,pc:'PC',profile:u.id,mall:'CPKR',login:u.id});
 await db.exec("INSERT INTO gm_order(order_no,payment_status) VALUES('old','PAID')");
 const cfg={save:true,revision:1,minutes:5,margin_bp:1000,enabled:true,parents:{AG000003:'AG000002'}};
 await assert.rejects(call(a,'policy',cfg),/권한/);
 await call(h,'policy',cfg);
 await db.exec(`INSERT INTO gm_order(order_no,payment_status) VALUES('shop','PAID'),('child','PAID'),('unpaid','WAIT'),('cancel','paid'),('defer','WAIT');
 UPDATE gm_order SET payment_status='PAID' WHERE order_no='defer';
 UPDATE gm_order SET customer_status='CANCEL_REQUESTED' WHERE order_no='cancel';
 INSERT INTO gm_order_shop_attribution(order_no,buyer,state,shop,seller_id,purchase_id) VALUES
 ('shop','buyer','assigned','AG000002','owner','1'),('child','buyer','assigned','AG000003','child','2');
 INSERT INTO gm_order_item(order_no,pi_ii_vi,mall_code,created_at) SELECT order_no,'7958974_1084656771_72742507245','CPKR',now() FROM gm_order;`);
 const count=async sql=>(await db.query(sql)).rows.length;
 assert.equal(await count('SELECT * FROM gm_dispatch_inbox'),4);
 await tick(pool);
 const view=u=>call(u,'view');
 assert.deepEqual((await view(b)).queue.map(w=>w.order_no).sort(),['child','shop']);
 assert.deepEqual((await view(a)).queue.map(w=>w.order_no),['defer']);
 assert.equal((await view(b)).shopRunner,true);
 assert.equal((await view(a)).shopRunner,true);
 await db.exec("INSERT INTO gm_member VALUES ('sub');INSERT INTO gm_shop_seller_terms VALUES('AG000003','sub','business',now())");
 await call(h,'grant',{member:'sub',shop:'AG000003',kind:'BUSINESS',enabled:true});
 const sub={id:'sub',browser:'third'};
 await call(sub,'bind',{confirmed:true,pc:'PC',profile:'third',mall:'CPKR',login:'sub'});
 await db.exec("INSERT INTO gm_dispatch_presence SELECT 3,now(),changed_at FROM gm_dispatch_grant WHERE member_id='sub'");
 await db.transaction(c=>route(c,'CPKR'));
 assert.deepEqual((await view(sub)).queue.map(w=>w.order_no),['child']);
 await db.exec("DELETE FROM gm_dispatch_presence;UPDATE gm_dispatch_auto SET offline_since=now()-interval '7 minutes';INSERT INTO gm_dispatch_presence SELECT 2,now(),changed_at FROM gm_dispatch_grant WHERE member_id='owner'");
 await db.transaction(c=>route(c,'CPKR'));
 assert.equal((await view(b)).queue.length,2);
 const x=await call(h,'selection',{order:'defer',mall:'CPKR'});
 await call(h,'assign',{...x,member:null,confirmed:true});
 const pa={profile:'1',login:a.id},pb={profile:'2',login:b.id};
 assert.ok(!(await call(a,'poll',pa)).jobId);
 const j=await call(b,'poll',pb);
 assert.ok(j.jobId);
 assert.ok((await call(b,'poll',pb)).busy);
 await db.exec("DELETE FROM gm_dispatch_presence WHERE profile_id=2; UPDATE gm_dispatch_auto SET offline_since=now()-interval '7 minutes'");
 await db.transaction(c=>route(c,'CPKR'));
 assert.equal((await view(a)).queue.length,1);
 assert.equal((await view(b)).job.id,j.jobId);
 const args={...pb,job:j.jobId,confirmed:true};
 await assert.rejects(call(b,'verify',{...args,cost:9001}),/마진/);
 await call(b,'verify',{...args,cost:9000});
 await assert.rejects(call(b,'done',{...args,vendor:'xyz',cost:9000,payer:'AG000001'}),/사업자/);
 await call(b,'done',{...args,vendor:'xyz',cost:9000,payer:'AG000002'});
 const second=await call(a,'poll',pa);
 const fin={...pa,job:second.jobId,confirmed:true,cost:8500,payer:'AG000002',vendor:'vendor2'};
 await call(a,'verify',fin);await call(a,'done',fin);
 const report=await call(h,'admin');
 assert.equal(report.pending.length,1);assert.equal(report.stats.length,1);
 const proof={...fin,order:report.pending[0].order_no,evidence:'invoice'};
 await call(h,'payerConfirm',proof);
 await assert.rejects(call(h,'payerConfirm',proof),/상태/);
 assert.equal((await call(h,'admin')).stats.find(x=>x.operator_id==='derzon').payer_shop,'AG000002');
 const tower=await require('../auto-order/services/control_tower_service').listControlTower(pool,{});
 const completed=tower.rows.find(r=>r.order_no===proof.order);
 assert.equal(completed.payer_shop,'AG000002');
 assert.equal(completed.assigned_shop,'AG000001');
 assert.equal(completed.admin_id,'derzon');
 assert.ok(completed.payer_confirmed_at);
 const orders=await call(a,'orders',{filter:'DONE'});
 assert.equal(orders.orders[0].payer_shop,'AG000002');
 assert.equal(orders.orders[0].operator_id,'derzon');
 await call(h,'policy',{...cfg,revision:2,enabled:false});
 assert.equal((await call(a,'poll',pa)).disabled,true);
});
test('checkout refuses payment buttons, different accounts and mismatched options',()=>{
 const step=require('../auto-order-client/pc-runner/manual/extension/checkout');
 const spec={mall:'CPKR',product:'1',id:'2',vendor:'3',quantity:1};
 global.location={href:'https://www.coupang.com/vp/products/1?itemId=2&vendorItemId=3'};
 let clicks=0;
 const el={dataset:{loginId:'abc'},getClientRects:()=>[1],closest:()=>null,getAttribute:()=>null,tagName:'BUTTON',type:'button',value:'1',innerText:'결제하기',click(){clicks++;}};
 global.document={querySelectorAll:()=>[el]};global.getComputedStyle=()=>({});
 try{
  step(spec,'open','abc');el.innerText='바로 구매';step(spec,'open','other');step({...spec,vendor:'4'},'open','abc');
  assert.equal(clicks,0);step(spec,'open','abc');assert.equal(clicks,1);
 }finally{delete global.document;delete global.location;delete global.getComputedStyle;}
});

test('PC worker only prepares once and stops before payment, cancellation interrupts delivery',async()=>{
 const vm=require('node:vm');
 const base='auto-order-client/pc-runner/manual/extension/';
 for(const cancel of [false,true]){
  const steps=[],cache={};let listener;
  const data={profile:{id:3,mall:'CPKR',login:'test'},job:{id:7,state:'CHECKING'},automation:{},delivery:{receiver_name:'테스트'},items:[{quantity:1,pi_ii_vi:'100_200_300'}]};
  const chrome={runtime:{onMessage:{addListener:fn=>listener=fn}},tabs:{update:async()=>{},create:async()=>({id:2}),get:async()=>({status:'complete',url:'https://www.coupang.com/'})},
   storage:{session:{set:async v=>Object.assign(cache,v),get:async()=>cache},local:{get:async()=>cache,set:async v=>Object.assign(cache,v)}},
   scripting:{executeScript:async({func,args})=>{
    let result;
    if(func.name==='request'){
     assert.ok(['view','report'].includes(args[0]));
     result=args[0]==='view'?data:args[1].probe?{enabled:!(cancel&&steps.includes('quote'))}:{okToVerify:true};
    }else if(func.name==='readCoupangOffers'){steps.push('compare');result=null;}else if(func.name==='displayComparison'){result=true;}else if(func.name==='coupangSession'){result='matched';}else if(func.name==='checkoutStep'){steps.push(args[1]);result={ok:true,cost:9000};}
    else{assert.equal(func.name,'prepare');steps.push(args[0].delivery?'delivery':'product');result={ok:true};}
    return [{result}];
   }}};

  const restartWorker=()=>{const next=vm.createContext({URL,chrome,setTimeout:fn=>fn()});next.importScripts=(...names)=>names.forEach(n=>vm.runInContext(fs.readFileSync(base+n,'utf8'),next));vm.runInContext(fs.readFileSync(base+'worker.js','utf8'),next);};
  const origin='https://port-0-glomart-api-v2-mordwrnh222b6c36.sel3.cloudtype.app';
  for(let i=0;i<2;i++){restartWorker();await new Promise(resolve=>listener({job:'7'},{tab:{id:1},origin,url:origin+'/dispatch/',frameId:0},resolve));}
  assert.deepEqual(steps,cancel?['product','compare','open','quote']:['product','compare','open','quote','address','form','delivery']);
 }
});
