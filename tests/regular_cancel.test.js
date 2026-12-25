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
  if(sql.includes('FROM gm_order_item'))return {rows:[item]};
  if(sql.includes('FROM gm_order WHERE'))return {rows:[o]};
  if(sql.includes('FROM gm_auto_order WHERE'))return {rows:[{auto_order_no:'a',process_status:'READY',order_status:'NOT_ORDERED',ordered_item_count:0,...extra.job}]};
  if(sql.includes('FROM gm_auto_order_work WHERE'))return {rows:[{work_status:extra.work||'READY'}]};
  if(sql.includes('sum(use_amount)'))return {rows:[{points:0,deposit:extra.deposit||0}]};
  if(sql.includes('FROM gm_member'))return {rows:[{deposit_balance:0}]};
  if(sql.includes('FROM gm_deposit_balance'))return {rows:[{balance_amount:0}]};
  if(sql.includes('INSERT INTO gm_deposit_transaction'))return {rows:[{transaction_id:10}]};
  if(sql.includes('FROM gm_bank_transaction')&&extra.bank)return {rows:[{matched_amount:extra.bank}]};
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
 for(const extra of [{job:{ordered_item_count:1}},{work:'UNKNOWN'},{item:{tracking_number:'123'}}]){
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
