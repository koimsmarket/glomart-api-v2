'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const {action}=require('../services/order_history_service');
const events=require('../services/order_message_event_service');
const opts={member_id:'buyer',order_no:'sample',action:'direct_cancel',shipping_fee_ack:true,shipping_fee_confirmed:0};
function fixture(over={},extra={}){
 const o={...opts,payment_method:'bank_transfer',payment_status:'WAIT_PAYMENT',actual_payment_amount:0,
  seller_status:'READY_TO_ORDER',shipping_status:'pending',total_payment_price:30000,...over};
 const item={source_mall:'CPKR',item_shipping_status:'pending',...extra.item};
 const calls=[];
 const db={query:async(sql,args)=>{
  calls.push({sql,args});
  if(sql.includes('FROM gm_order_item'))return {rows:extra.items||[item]};
  if(sql.includes('FROM gm_order WHERE'))return {rows:[o]};
  if(sql.includes('FROM gm_auto_order WHERE'))return {rows:[{auto_order_no:'a',process_status:'READY',order_status:'NOT_ORDERED',ordered_item_count:0,...extra.job}]};
  if(sql.includes('FROM gm_auto_order_work WHERE'))return {rows:[{work_status:extra.work||'READY'}]};
  if(sql.includes('sum(use_amount)'))return {rows:[{points:0,deposit:extra.deposit||0}]};
  if(sql.includes('FROM gm_member'))return {rows:[{deposit_balance:0}]};
  if(sql.includes('FROM gm_deposit_balance'))return {rows:[{balance_amount:0}]};
  if(sql.includes('INSERT INTO gm_deposit_transaction'))return {rows:[{transaction_id:10}]};
  if(sql.includes('FROM gm_bank_transaction')&&extra.bank)return {rows:[{matched_amount:extra.bank}]};
  if(sql.includes("SET customer_status='CANCEL_REQUESTED'"))Object.assign(o,{customer_status:'CANCEL_REQUESTED',cancel_status:'REQUESTED',cs_status:'CANCEL_REQUESTED',cancel_requested_at:new Date()});
  if(sql.includes('INSERT INTO gm_cancel_refund'))extra.hold={origin:args[2],method:args[3],cash:args[4],points:args[5],deposit:args[6],state:args[7]};
  if(sql.includes('SELECT * FROM gm_cancel_refund'))return {rows:extra.hold?[extra.hold]:[]};
  if(sql.includes("SET seller_status='CANCELLED'"))o.seller_status='CANCELLED',o.customer_status='CANCEL_COMPLETED';
  return {rows:[]};
 }};
 return {calls,db};
}
test('ordinary cancellation with no receipt refunds nothing and rejects duplicate',async t=>{
 t.mock.method(events,'create',async()=>({}));
 const {db,calls}=fixture();
 assert.equal((await action(db,opts)).action,'direct_cancel');
 assert.ok(!calls.some(x=>/INSERT INTO gm_(cancel_refund|deposit|point)/.test(x.sql)));
 await assert.rejects(action(db,opts),/action_not_allowed/);
});
test('deposit usage restores only recorded amount once',async t=>{
 t.mock.method(events,'create',async()=>({}));
 const {db,calls}=fixture({payment_status:'PARTIALLY_PAID'},{deposit:12000});
 const {refund}=await action(db,opts);
 assert.equal(refund.cash,0);assert.equal(refund.deposit,12000);
 await assert.rejects(action(db,opts));
 const entries=calls.filter(x=>x.sql.includes('INSERT INTO gm_deposit_transaction'));
 assert.equal(entries.length,1);assert.equal(entries[0].args[2],12000);
});
test('dispatch evidence and unknown work never immediately refund',async t=>{
 t.mock.method(events,'create',async()=>({}));
 for(const extra of [{job:{ordered_item_count:1}},{work:'UNKNOWN'}]){
  const {db}=fixture({},extra);
  assert.equal((await action(db,opts)).action,'cancel_request');
 }
});
test('unmatched amount and unconfirmed bank receipt block refund',async()=>{
 for(const [o,x] of [[{actual_payment_amount:99},{}],[{},{bank:99}]]){
  const {db}=fixture(o,x);await assert.rejects(action(db,opts),/bank_reconciliation_required/);
 }
});
test('native Cafe24 cancellation cannot enter ordinary action',async()=>{
 const {db}=fixture({cafe24_order_no:'c'},{item:{source_mall:'GMKR'}});
 await assert.rejects(action(db,opts),/cafe24_action_must_use_cafe24_bridge/);
});
const {normalizeOrder}=require('../services/order_history_service');
const good={source_mall:'CPKR',item_shipping_status:'pending',pi_ii_vi:'a',quantity:2};
const choice={action:'partial_cancel_request',selected_items:[{pi_ii_vi:'a',quantity:2}]};
test('mixed and external: one blocked line rejects both full paths before any writes',async()=>{
 for(const source_mall of ['GMKR','CPKR']){
  for(const bad of [{shipping_started_at:new Date()},{tracking_number:'123'},{shipping_completed_at:new Date()},{item_shipping_status:'IN_TRANSIT'},{item_order_status:'IN_PRODUCTION'},{item_order_status:'제작중'},{cancelable_yn:'N'}]){
   const items=[good,{...good,source_mall,pi_ii_vi:'b',...bad}];
   const {db,calls}=fixture({},{items});
   assert.deepEqual(normalizeOrder({seller_status:'READY_TO_ORDER'},items).cancellation.eligible,['a']);
   for(const actionName of ['direct_cancel','cancel_request'])await assert.rejects(action(db,{...opts,action:actionName}),/whole_cancel_blocked/);
   for(const entry of [{pi_ii_vi:'b',quantity:2},{pi_ii_vi:'a',quantity:1}])
    await assert.rejects(action(db,{...opts,...choice,selected_items:[entry]}),/cs_selection_invalid/);
   assert.ok(!calls.some(x=>/^\s*(UPDATE|INSERT|DELETE)/.test(x.sql)));
   const result=await action(db,{...opts,...choice});
   assert.ok(result.review);
   const writes=calls.filter(x=>/^\s*(UPDATE|INSERT|DELETE)/.test(x.sql));
   assert.equal(writes.length,1);assert.match(writes[0].sql,/CANCEL_PARTIAL_REQUESTED/);
   assert.match(writes[0].args[2],/a:2/);
  }
 }
});
test('late shipment and repeat partial requests cannot refund',async()=>{
 const items=[{...good,tracking_number:'new'},{...good,source_mall:'GMKR',pi_ii_vi:'b',item_order_status:'제작중'}];
 const {db}=fixture({},{items});
 await assert.rejects(action(db,{...opts,...choice}),/action_not_allowed/);
 const pending=fixture({customer_status:'CANCEL_PARTIAL_REQUESTED'},{items:[good,items[1]]});
 await assert.rejects(action(pending.db,{...opts,...choice}),/action_not_allowed/);
});
test('paid G-PAY order before dispatch automatically queues exact refund',async t=>{
 t.mock.method(events,'create',async()=>({}));
 const {db,calls}=fixture({payment_method:'GPAY',payment_status:'PAID',actual_payment_amount:8400,total_payment_price:8400});
 const result=await action(db,opts);
 assert.equal(result.action,'direct_cancel');
 assert.ok(calls.some(x=>x.sql.includes("refund_status='PENDING'")&&x.args[2]===8400));
});

test('mixed order: hold first, recheck remote before restoring deposit, no cash',async t=>{
 const old=process.env.CAFE24_ORDER_ACCESS_TOKEN;
 process.env.CAFE24_ORDER_ACCESS_TOKEN='simulated';
 t.after(()=>{if(old===undefined)delete process.env.CAFE24_ORDER_ACCESS_TOKEN;else process.env.CAFE24_ORDER_ACCESS_TOKEN=old});
 t.mock.method(events,'create',async()=>({}));
 const id='20260828-0000017';
 for(const mode of ['wrong','shipped','paid','timeout','pending','success']){
  const {db,calls}=fixture({cafe24_order_no:id},{deposit:94790,items:[good,{...good,source_mall:'GMKR',pi_ii_vi:'151:000A:F:733'}]});
  let posts=0;
  const amount={points_spent_amount:'0',credits_spent_amount:'0'};
  const fetchMock=t.mock.method(global,'fetch',async(url,req)=>{
    assert.ok(calls.some(x=>x.sql==='COMMIT'));
    if(req.method==='POST'){
      posts++;
      if(mode==='timeout')throw Error('timeout');
      return {ok:true,json:async()=>({cancellation:{order_id:id}})};
    }
    const done=posts&&mode==='success';
    return {ok:true,json:async()=>({order:{order_id:id,member_id:mode==='wrong'?'other':'buyer',paid:mode==='paid'?'T':'F',canceled:done?'T':'F',
       initial_order_amount:amount,actual_order_amount:amount,refunds:[],items:[{product_no:151,quantity:2,order_status:done?'C40':mode==='shipped'?'N30':'N00',order_item_code:'sample'}]}})};
  });
  const r=await action(db,{...opts,action:'cancel_request'});
  fetchMock.mock.restore();
  assert.equal(posts,['success','pending','timeout'].includes(mode)?1:0,mode);
  assert.equal(r.action,mode==='success'?'direct_cancel':'cancel_request',mode);
  assert.equal(r.refund.cash,0);
  assert.equal(calls.filter(x=>x.sql.includes('INSERT INTO gm_deposit_transaction')).length,mode==='success'?1:0);
  if(mode==='success')assert.equal(r.refund.deposit,94790);
 }
});
