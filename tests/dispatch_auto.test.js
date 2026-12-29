'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs');
const {PGlite}=require(process.env.SHOP_TEST_PGLITE||'@electric-sql/pglite');
const {run}=require('../auto-order/services/manual_dispatch');
const {tick,route}=require('../auto-order/services/dispatch_auto');
async function setupDispatch(t){
 const db=new PGlite();t.after(()=>db.close());
 const h={hq:true,id:'HQ'},a={id:'derzon',browser:'one'},b={id:'owner',browser:'two'};
 const call=(actor,key,args)=>db.transaction(c=>run(c,actor,key,args));
 const pool={query:(...args)=>db.query(...args),connect:async()=>({release(){},query:(...args)=>db.query(...args)})};
 await db.exec(`CREATE TABLE gm_member(member_id text primary key);
 INSERT INTO gm_member VALUES('derzon'),('owner');
 CREATE TABLE gm_shop_seller_terms(shop text,seller_id text,seller_kind text,effective_at timestamptz default now());
 INSERT INTO gm_shop_seller_terms VALUES('AG000002','owner','business',now());
 CREATE TABLE gm_order_item(order_no text,pi_ii_vi text,mall_code text,product_url text,created_at timestamp,product_name text default 'test',quantity int default 1,product_amount int default 10000);
 CREATE TABLE gm_order(order_no text primary key,member_id text,payment_status text,order_status text,customer_status text,seller_status text,shipping_status text default 'pending',updated_at timestamp,cs_status text,cancel_status text,refund_status text,refund_amount int,refund_completed_at timestamp,purchase_confirmed_at timestamp,purchase_confirmed_yn text,
 receiver_name text,receiver_mobile text,receiver_phone text,receiver_safe_phone text,receiver_zipcode text,receiver_address1 text,receiver_address2 text,delivery_memo text,ordered_at timestamp default now(),total_payment_price int default 10000);`);
 for(const f of ['101_gm_auto_order','161_order_shop_attribution','164_manual_dispatch','167_dispatch_assignment','171_dispatch_payment','209_dispatch_transfer','209_dispatch_transfer','168_dispatch_auto','173_dispatch_live','174_cancel_delegation','174_cancel_delegation','115_gm_order_tax_amount'])
  await db.exec(fs.readFileSync('migrations/'+f+'.sql','utf8').replace(/^\uFEFF/,''));
 await call(h,'grant',{member:b.id,kind:'BUSINESS',shop:'AG000002',enabled:true});
 for(const u of [a,b])await call(u,'bind',{confirmed:true,pc:'PC',profile:u.id,mall:'CPKR',login:u.id});
 await db.exec("INSERT INTO gm_order(order_no,payment_status) VALUES('old','PAID')");
 const cfg={save:true,revision:1,minutes:5,margin_bp:1000,enabled:true,parents:{AG000003:'AG000002'}};
 await assert.rejects(call(a,'policy',cfg),/권한/);
 await call(h,'policy',cfg);
 return {db,h,a,b,call,pool,cfg};
}
test('payment queue, parent shop, fallback, manual holds, proof, operator credit and margin',async t=>{
 const {db,h,a,b,call,pool,cfg}=await setupDispatch(t);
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
 const beforeBeat=(await view(b)).queue;
 const beat=await call(b,'poll',{...pb,heartbeat:true});
 assert.deepEqual(beat,{heartbeat:true,busy:false});
 assert.deepEqual((await view(b)).queue,beforeBeat);
 const j=await call(b,'poll',pb);
 assert.ok(j.jobId);
 assert.ok((await call(b,'poll',pb)).busy);
 assert.deepEqual(await call(b,'poll',{...pb,heartbeat:true}),{heartbeat:true,busy:true});
 await db.exec("DELETE FROM gm_dispatch_presence WHERE profile_id=2; UPDATE gm_dispatch_auto SET offline_since=now()-interval '7 minutes'");
 await db.transaction(c=>route(c,'CPKR'));
 assert.equal((await view(a)).queue.length,1);
 assert.equal((await view(b)).job.id,j.jobId);
 const args={...pb,job:j.jobId,confirmed:true};
 await db.exec(fs.readFileSync('migrations/39_gm_order_message.sql','utf8'));
 await assert.rejects(db.transaction(async c=>{
  const pending=await run(c,h,'selection',{order:'defer',mall:'CPKR'});
  await run(c,h,'assign',{...pending,member:b.id,shop:'AG000002',confirmed:true});
  const order=pending.order,sku='7958974_1084656771_72742507245';
  const product_url='https://www.coupang.com/vp/products/7958974?itemId=1084656771&vendorItemId=72742507245';
  await c.query('UPDATE gm_auto_order SET actual_payment_amount=8400 WHERE order_no=$1',[order]);
  await c.query('UPDATE gm_order_item SET product_url=$2 WHERE order_no=$1',[order,product_url]);
  const next={...pb,current:j.jobId,order,amount:8400};
  await c.query('SAVEPOINT multi_preview');
  await c.query("UPDATE gm_auto_order SET received_item_count=2 WHERE order_no=$1",[order]);
  await c.query("INSERT INTO gm_auto_order_item(auto_order_no,order_no,pi_ii_vi,mall_code) SELECT auto_order_no,order_no,'80000_20000_30000',mall_code FROM gm_auto_order WHERE order_no=$1",[order]);
  const preview={...next,multiPreview:true,entryForRunner:true,lines:[sku,'80000_20000_30000'].map(pi_ii_vi=>({pi_ii_vi,quantity:1}))};
  assert.ok((await run(c,b,'prepareNext',preview)).delivery);
  for(const patch of [{reserve:true},{lines:[]},{amount:1},{entryForRunner:false}])
   await assert.rejects(run(c,b,'prepareNext',{...preview,...patch}));
  await assert.rejects(run(c,a,'prepareNext',preview));
  await c.query('ROLLBACK TO SAVEPOINT multi_preview');
  await c.query('SAVEPOINT manual_wait');
  await c.query("UPDATE gm_dispatch_job SET created_at=now()-interval '2 hours' WHERE id=$1",[j.jobId]);
  await c.query("UPDATE gm_dispatch_auto SET job_id=NULL WHERE job_id=$1",[j.jobId]);
  await c.query("INSERT INTO gm_dispatch_payment(shop,preferred,money_profile) VALUES('AG000002','MONEY',2) ON CONFLICT(shop) DO UPDATE SET preferred='MONEY',money_profile=2");
  await c.query("INSERT INTO gm_dispatch_certificate(shop,owner_id,registration) VALUES('AG000002','owner','1234567890') ON CONFLICT DO NOTHING");
  const peek=()=>run(c,b,'poll',{...pb,previewOnly:true,nextWhileManual:true});
  const candidate=(await peek()).preview;
  assert.equal(candidate.order,order);
  assert.equal(candidate.autoNext,true);
  assert.equal((await run(c,b,'poll',{...pb,heartbeat:true,nextWhileManual:true})).preview,undefined);
  const intent={...candidate,...pb};
  const both={...intent,entryForRunner:true,withCurrent:true};
  const paired=await run(c,b,'prepareNext',both);
  assert.deepEqual(paired.current,await run(c,b,'view',{entryForRunner:true}));
  assert.deepEqual(paired.reservation,await run(c,b,'prepareNext',{...both,withCurrent:false}));
  await assert.rejects(run(c,a,'prepareNext',both));
  await run(c,b,'prepareNext',{...intent,reserve:true,cost:7000});
  assert.equal((await peek()).preview,undefined);
  await assert.rejects(run(c,b,'prepareNext',{...intent,reserve:true,cost:7000}));
  assert.ok((await run(c,b,'prepareNext',{...intent,reserved:true})).delivery);
  await assert.rejects(run(c,b,'prepareNext',both));
  assert.deepEqual((await run(c,b,'prepareNext',{...both,reserved:true})).reservation,paired.reservation);
  assert.equal((await run(c,b,'view')).job.id,j.jobId);
  const link={...intent,secondary:true,work:paired.reservation.work,sku:paired.reservation.item.pi_ii_vi,checkout:'12345678901',cost:7000};
  await assert.rejects(run(c,b,'bindCheckout',{...link,cost:6999}));
  await assert.rejects(run(c,b,'bindCheckout',{...link,revision:'stale'}));
  assert.ok((await run(c,b,'bindCheckout',link)).linked);
  await assert.rejects(run(c,b,'bindCheckout',link));
  const recovered=await run(c,b,'receiptBinding',{checkout:link.checkout});
  assert.equal(recovered.binding.order,link.order);
  assert.equal(recovered.binding.cost,link.cost);
  const receipt={...recovered.binding,vendor:'987654321012'};
  const mobile=(await run(c,{...b,browser:'unpaired-phone'},'mobilePending')).tasks;
  assert.equal(mobile.length,1);
  assert.equal(mobile[0].order,order);
  assert.equal(mobile[0].cost,7000);
  assert.ok(!('checkout' in mobile[0]));
  await assert.rejects(run(c,b,'receipt',{...receipt,cost:6999}));
  await assert.rejects(run(c,b,'receipt',{...receipt,checkout:'12345678902'}));
  assert.equal((await run(c,b,'receipt',receipt)).vendor,receipt.vendor);
  await assert.rejects(run(c,b,'receipt',receipt));
  assert.equal((await run(c,b,'view')).job.id,j.jobId);
  await c.query('ROLLBACK TO SAVEPOINT manual_wait');
  const stage=await run(c,b,'prepareNext',next);
  assert.equal(stage.item.product_url,product_url);
  await assert.rejects(run(c,a,'prepareNext',next));
  await assert.rejects(run(c,b,'prepareNext',{...next,reserve:true,cost:8401,revision:stage.revision}));
  await run(c,b,'prepareNext',{...next,reserve:true,cost:7000,revision:stage.revision});
  await assert.rejects(run(c,b,'prepareNext',next));
  const previewPoll=()=>run(c,b,'poll',{...pb,previewOnly:true});
  await c.query("INSERT INTO gm_dispatch_log(actor,action,details) VALUES('owner','bindCheckout',$1)",[JSON.stringify({job:String(j.jobId)})]);
  assert.equal((await previewPoll()).preview.order,order);
  assert.equal((await run(c,b,'view')).job.id,j.jobId);
  await c.query("UPDATE gm_order SET customer_status='CANCEL_REQUESTED' WHERE order_no=$1",[order]);
  assert.equal((await previewPoll()).preview,undefined);
  await c.query("UPDATE gm_order SET customer_status=NULL WHERE order_no=$1",[order]);
  assert.equal((await run(c,b,'prepareNext',{...next,reserved:true,revision:stage.revision})).work,stage.work);
  await c.query('UPDATE gm_dispatch_policy SET enabled=false');
  await assert.rejects(run(c,b,'prepareNext',next));
  const req={...pb,order,amount:8400,confirmed:true};
  const initial=await run(c,b,'preflight',req);
  assert.equal(initial.item.product_url,product_url);
  const quote={...req,product_url,revision:initial.revision,cost:22180,detail:{sku,quantity:1,unitPrice:22180}};
  await assert.rejects(run(c,a,'preflight',quote));
  assert.equal((await run(c,b,'preflight',quote)).over,true);
  await assert.rejects(run(c,b,'preflight',quote));
  assert.equal((await run(c,b,'view')).job.id,j.jobId);
  assert.equal((await c.query('SELECT order_no FROM gm_order_message')).rows[0].order_no,order);
  const notify=require('../auto-order/services/dispatch_notice');
  await c.query("UPDATE gm_order SET member_id='customer' WHERE order_no=$1",[order]);
  assert.equal(await notify.recover(c,order),false);
  let count=0;
  const send=async(o,s,m)=>{assert.equal(o,order);assert.equal(m,'customer');count++;return 1};
  await notify.drain(c,send);
  await notify.drain(c,send);
  assert.equal(count,1);
  assert.equal(await notify.recover(c,order),false);
  await c.query('ALTER TABLE gm_order ADD COLUMN cancel_requested_at timestamptz');
  const issues=require('../auto-order/services/dispatch_attention');
  for(const actor of [null,{id:'owner',shop:'AG000002'}])
   assert.match((await issues(c,actor)).issues.find(x=>x.order_no===order).reason,/가격 초과.*푸시 발송 완료/);
  throw Error('rollback-preflight');
 }),/rollback-preflight/);
 await assert.rejects(db.transaction(async c=>{
  const detail={sku:'7958974_1084656771_72742507245',quantity:1,unitPrice:22180};
  const checkPrice=cost=>run(c,b,'report',{...args,cost,detail:{...detail,unitPrice:cost}});
  await c.query('UPDATE gm_auto_order SET actual_payment_amount=8400 WHERE order_no=$1',[(await run(c,b,'view')).job.order_no]);
  assert.equal((await checkPrice(7560)).detailApproved,true);
  assert.equal((await checkPrice(8000)).detailApproved,false);
  assert.equal((await c.query('SELECT * FROM gm_order_message')).rows.length,0);
  for(let i=0;i<2;i++)assert.equal((await checkPrice(22180)).detailApproved,false);
  const v=await run(c,b,'view');
  assert.equal(v.automation.held,true);
  assert.equal(Number(v.automation.quote),22180);
  const messages=(await c.query('SELECT * FROM gm_order_message')).rows;
  assert.equal(messages.length,1);
  assert.equal(messages[0].order_no,v.job.order_no);
  assert.match(messages[0].direct_message,/마이쇼핑.*주문 취소/);
  assert.equal((await run(c,b,'report',{...args,probe:true})).enabled,false);
  await assert.rejects(run(c,b,'verify',{...args,cost:1}),/마진/);
  throw Error('rollback-test-price');
 }),/rollback-test-price/);
 await assert.rejects(call(b,'verify',{...args,cost:9001}),/마진/);
 await call(b,'verify',{...args,cost:9000});
 await assert.rejects(call(b,'done',{...args,vendor:'xyz',cost:9000,payer:'AG000001'}),/사업자/);
 await call(b,'done',{...args,vendor:'xyz',cost:9000,payer:'AG000002'});
 const second=await call(a,'poll',pa);
 const fin={...pa,job:second.jobId,confirmed:true,cost:8500,payer:'AG000002',vendor:'vendor2'};
 await call(a,'verify',fin);await call(a,'done',fin);
 const report=await call(h,'admin');
 assert.ok(report.profiles.length && report.profiles.every(p=>!('login' in p||'profile' in p||'pc' in p)));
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
  const data={profile:{id:3,mall:'CPKR',login:'test'},job:{id:7,state:'CHECKING'},automation:{},delivery:{receiver_name:'테스트'},items:[{product_name:'신라면 120g, 30개',quantity:1,pi_ii_vi:'100_200_300'}]};
  const chrome={runtime:{onMessage:{addListener:fn=>listener=fn}},tabs:{query:async()=>[],update:async()=>{},create:async()=>({id:2}),get:async()=>({status:'complete',url:'https://www.coupang.com/'})},
   storage:{session:{set:async v=>Object.assign(cache,v),get:async()=>cache},local:{get:async()=>cache,set:async v=>Object.assign(cache,v)}},
   scripting:{executeScript:async({func,args})=>{
    let result;
    if(func.name==='request'){
     assert.ok(['view','report'].includes(args[0]));
     result=args[0]==='view'?data:args[1].probe?{enabled:!(cancel&&steps.includes('quote'))}:{okToVerify:true};
     if(args[1]?.detail)result={detailApproved:true};
    }else if(func.name==='readCoupangOffers'){
     steps.push('price');
     result={group:'100',item:'200',vendor:'300',title:'신라면 120g, 30개',details:['개당 중량: 120g','종류: 봉지','쿠팡상품번호: 100 - 200'],section:'30개\n9,000원'};
    }else if(func.name==='displayComparison'){result=true;}else if(func.name==='coupangSession'){result='matched';}else if(func.name==='checkoutStep'){steps.push(args[1]);result={ok:true,cost:9000};}
    else{assert.equal(func.name,'prepare');steps.push(args[0].delivery?'delivery':'product');result={ok:true};}
    return [{result}];
   }}};

  const restartWorker=()=>{const next=vm.createContext({URL,chrome,setTimeout:fn=>fn()});next.importScripts=(...names)=>names.forEach(n=>vm.runInContext(fs.readFileSync(base+n,'utf8'),next));vm.runInContext(fs.readFileSync(base+'worker.js','utf8'),next);};
  const origin='https://biz.glomart.kr';
  for(let i=0;i<2;i++){restartWorker();await new Promise(resolve=>listener({job:'7'},{tab:{id:1},origin,url:origin+'/dispatch/',frameId:0},resolve));}
  const before=['product','price','price','price','open','quote'];
  assert.deepEqual(steps,cancel?before:[...before,'address','form','quote','delivery','quote']);
 }
});
test('committed sale wakes real scheduler, shop claims once, customer request blocks worker without purchasing', {timeout:30000},async t=>{
 const {db,pool,a,call}=await setupDispatch(t);
 await db.exec('ALTER TABLE gm_order ADD COLUMN cancel_requested_at timestamptz');
 const {subscribe,deliver}=require('../auto-order/services/dispatch_live');
 const {EventEmitter,once}=require('node:events');
 const events=new EventEmitter(),pa={profile:'1',login:a.id},hq=[],shop=[];
 for(const member of [null,{id:a.id,shop:'AG000001'}]){
  const stream=new EventEmitter();stream.set=()=>{};stream.end=()=>stream.emit('close');t.after(stream.end);
  stream.write=line=>{
   const {kind}=JSON.parse(line);
   (member?shop:hq).push(kind);
   if(member&&kind==='assign')call(a,'poll',pa).then(r=>events.emit('job',r.jobId),e=>events.emit('error',e));
   if(member&&kind==='cancel')events.emit('stopped');
   return true;
  };
  subscribe(stream,member,()=>true);
 }
 await call(a,'poll',pa);
 const fail=e=>events.emit('error',e);
 await db.listen('gm_dispatch_live',payload=>{setImmediate(()=>deliver(pool,payload,()=>{tick(pool).catch(fail);}).catch(fail));});
 const ready=once(events,'job');
 await db.exec(`BEGIN;
 INSERT INTO gm_order(order_no,payment_status) VALUES('sim','PAID');
 INSERT INTO gm_order_item(order_no,pi_ii_vi,mall_code,created_at) VALUES('sim','7958974_1084656771_72742507245','CPKR',now());
 COMMIT;`);
 const [job]=await ready;
 assert.ok(job);
 assert.equal((await call(a,'poll',pa)).busy,true);
 const check=()=>call(a,'report',{...pa,job,probe:true,confirmed:true});
 assert.equal((await check()).enabled,true);
 const stopped=once(events,'stopped');
 await db.exec("UPDATE gm_order SET customer_status='CANCEL_REQUESTED' WHERE order_no='sim'");
 await stopped;
 await assert.rejects(check());
 const alerts=require('../auto-order/services/dispatch_attention');
 assert.equal((await alerts(pool)).issues[0].order_no,'sim');
 assert.equal((await alerts(pool,{id:'derzon',shop:'AG000001'})).total,1);
 assert.equal((await alerts(pool,{id:'owner',shop:'AG000002'})).total,0);
 assert.deepEqual(hq.filter(x=>x!=='attention'),['ready','paid','assign','cancel']);
 assert.deepEqual(shop.filter(x=>x!=='attention'),['ready','assign','cancel']);
 assert.equal((await db.query("SELECT * FROM gm_dispatch_job")).rows.length,1);
 assert.equal((await db.query("SELECT * FROM gm_auto_order WHERE mall_order_no IS NOT NULL")).rows.length,0);
});
require('./delegate_cases.cjs')(setupDispatch);

test('board separates HQ, parent, assigned staff, dates, cancellation and runner status',async t=>{
 const {db}=await setupDispatch(t);
 await db.exec(fs.readFileSync('migrations/172_dispatch_session.sql','utf8'));
 await db.exec(`INSERT INTO gm_order(order_no,payment_status,ordered_at,customer_status)
 SELECT k,'PAID',(now() AT TIME ZONE 'Asia/Seoul')::date-d,s FROM (values
 ('one',0,null),('two',0,null),('child',1,null),('cancel',3,'CANCEL_REQUESTED'),('closed',4,'CANCEL_COMPLETED'),('done',0,null)) v(k,d,s);
 INSERT INTO gm_order_shop_attribution(order_no,buyer,state,shop,seller_id,purchase_id)
 SELECT order_no,'buyer','assigned',CASE WHEN order_no='child' THEN 'AG000003' ELSE 'AG000002' END,'owner','1' FROM gm_order WHERE order_no NOT IN ('one','old');
 INSERT INTO gm_auto_order(auto_order_no,order_no,ordered_at,member_id,mall_code,received_item_count,order_status)
 SELECT order_no,order_no,ordered_at,'buyer','CPKR',1,CASE WHEN order_no='done' THEN 'ORDERED' ELSE 'NOT_ORDERED' END FROM gm_order WHERE order_no<>'old';
 INSERT INTO gm_dispatch_presence SELECT 2,now(),changed_at FROM gm_dispatch_grant WHERE member_id='owner';`);
 const query=require('../auto-order/services/dispatch_board');
 const who=(await db.query("SELECT * FROM gm_dispatch_grant WHERE member_id='owner'")).rows[0];
 const all=await query(db,null,{}),own=await query(db,who,{}),staff=await query(db,{...who,kind:'HQ'},{});
 assert.equal(+all.pending,2);assert.equal(+own.matches,1);assert.equal(+own.done,1);
 assert.equal(own.orders[0].order_no,'two');assert.equal(+staff.matches,0);
 assert.ok(own.people[0].online);assert.equal(own.people.length,1);
 const live=require('../auto-order/services/dispatch_live');
 const res=new (require('node:events').EventEmitter)();res.set=()=>{};res.write=()=>true;
 await db.exec("INSERT INTO gm_dispatch_session(digest,browser_hash,member_id,grant_version) SELECT 'test-token','two',member_id,changed_at FROM gm_dispatch_grant WHERE member_id='owner'");
 live.subscribe(res,{id:'owner',digest:'test-token'},async()=>true);
 try{
  const p=(await query(db,who,{})).people[0];assert.ok(p.logged&&p.connected&&p.online);
 }finally{res.emit('close')}
 await db.exec("UPDATE gm_dispatch_presence SET seen=now()-interval '91 seconds'");
 const offline=(await query(db,who,{})).people[0];
 assert.ok(offline.logged&&!offline.connected&&!offline.online);
 assert.equal(+own.cancel,1);assert.equal(+own.earlier,1);
 assert.equal((await query(db,who,{section:'earlier'})).orders[0].order_no,'child');
 assert.equal((await query(db,who,{section:'cancel'})).orders[0].order_no,'cancel');
 assert.equal(+(await query(db,who,{period:'yesterday'})).matches,1);
 assert.equal(+(await query(db,who,{period:'week'})).matches,2);
 assert.equal(+(await query(db,who,{period:'month',month:all.today.slice(0,7),state:'done'})).matches,1);
 assert.equal(+(await query(db,who,{shop:'AG000001'})).matches,0);
 await assert.rejects(query(db,who,{period:'month',month:'2026-13'}));
});
test('mobile preview shares desktop claim and rolls back malformed delivery',async t=>{
 const {db,a,call,pool}=await setupDispatch(t);
 const {preview}=require('../auto-order/services/mobile_preview');
 const profile=String((await call(a,'view')).profile.id);
 const acquire=()=>db.transaction(c=>preview(c,a,run,profile));
 await db.exec(`INSERT INTO gm_dispatch_certificate(shop,owner_id,registration) VALUES ('AG000001','derzon','0000000000');
 INSERT INTO gm_dispatch_payment(shop,money_profile,preferred) VALUES('AG000001',1,'MONEY');
 INSERT INTO gm_order(order_no,payment_status,receiver_name,receiver_mobile,receiver_zipcode,receiver_address1,receiver_address2,delivery_memo)
 VALUES('mock','PAID','mock','01000000000','00000','road','unit','door');
 INSERT INTO gm_order_item(order_no,pi_ii_vi,mall_code,created_at,product_url)
 VALUES('mock','11_22_33','CPKR',now(),'https://www.coupang.com/vp/products/11?itemId=22&vendorItemId=33');`);
 await tick(pool);
 await db.exec("UPDATE gm_auto_order_item SET option_value='one';UPDATE gm_auto_order SET actual_payment_amount=10000");
 const w=(await call(a,'view')).queue[0];
 assert.equal(w.order_no,'mock');
 await assert.rejects(acquire,e=>e.status===409);
 assert.equal((await call(a,'view')).queue.length,1);
 const prev=process.env.GM_AUTO_ORDER_CREDENTIAL_KEY;
 process.env.GM_AUTO_ORDER_CREDENTIAL_KEY=require('crypto').randomBytes(32).toString('hex');
 t.after(()=>{if(prev===undefined)delete process.env.GM_AUTO_ORDER_CREDENTIAL_KEY;else process.env.GM_AUTO_ORDER_CREDENTIAL_KEY=prev;});
 await require('../services/order_entry').save(db,'mock',{receiver_zipcode:'00000',receiver_address1:'road',receiver_address2:'unit'},{mode:'open'});
 const {task}=await acquire();
 assert.equal(task.order,'mock');assert.equal(task.maxCost,9000);
 const recheck=(attrs={})=>db.transaction(c=>require('../auto-order/services/mobile_preview').recheck(c,a,run,profile,{order:task.order,job:task.job,...attrs}));
 assert.deepEqual((await recheck()).task,task);
 await assert.rejects(recheck({order:'other'}));
 await db.exec("UPDATE gm_order SET customer_status='CANCEL_REQUESTED' WHERE order_no='mock'");
 await assert.rejects(recheck());
 await db.exec("UPDATE gm_order SET customer_status=NULL WHERE order_no='mock'");
 assert.equal((await recheck({result:'ready'})).recorded,true);
 await assert.rejects(recheck());
 assert.equal((await acquire()).task,null);
 await assert.rejects(call(a,'claim',{profile,login:a.id,work:w.work_id,order:'mock',mall:'CPKR'}));
 assert.equal((await db.query('SELECT * FROM gm_dispatch_job')).rows.length,1);
});
